import csv
import hashlib
import json
import math
import subprocess
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from statistics import mean


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'output/weather-verification'
RAW = OUT / 'raw'
DAY = timedelta(days=1)
HOUR = timedelta(hours=1)
KANSAS = [
    ('Belleville 2W', '2025-10-20', '2026-07-01'),
    ('Parsons', '2025-10-02', '2026-06-11'),
    ('Ottawa 2SE', '2025-11-17', '2026-07-13'),
    ('Hutchinson 10SW', '2025-10-16', '2026-06-10'),
    ('Tribune', '2025-10-08', '2026-07-09'),
]
CHINA = [('Yanzhou', '54916099999'), ('Xuzhou', '58027099999'), ('Fuyang', '58203099999'), ('Zhumadian', '57290099999')]
CN_START, CN_END = date(2024, 10, 1), date(2025, 6, 20)
RUN_ORDER = [site for site, *_ in KANSAS] + ['Yanzhou', 'Fuyang']
HKO = ['TKL', 'LFS', 'HKO']
RULES = ROOT / 'scripts/weather-verification-replay.js'


def days(start, end):
    return [start + DAY * offset for offset in range((end - start).days + 1)]


def read_json(file):
    return json.loads(file.read_text())


def rows(file, delimiter=','):
    with file.open(newline='') as stream:
        yield from csv.DictReader(stream, delimiter=delimiter)


def numeric(value):
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def report(file, value):
    (OUT / file).write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n')


def records_csv(file, entries):
    with (OUT / file).open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(entries[0]))
        writer.writeheader()
        writer.writerows(entries)


def product(cases):
    result = subprocess.run(['node', RULES, 'rules'], input=json.dumps(cases), capture_output=True, check=True, text=True)
    return json.loads(result.stdout)


def meteo_daily(entry):
    daily = entry['daily']
    return {date.fromisoformat(day): tuple(daily[param][index] for param in ('temperature_2m_mean', 'precipitation_sum', 'wind_speed_10m_max')) for index, day in enumerate(daily['time'])}


def hourly(entry, field):
    return dict(zip(map(datetime.fromisoformat, entry['hourly']['time']), entry['hourly'][field], strict=True))


def rain_sum(series, local_day, utc_offset=0, end_local_hour=0):
    start = datetime.combine(local_day, datetime.min.time()) + (end_local_hour - utc_offset) * HOUR
    values = [series.get(start + offset * HOUR) for offset in range(1, 25)]
    return sum(values) if None not in values else None


def counts(pairs, threshold=1):
    hits = sum(actual >= threshold and model >= threshold for actual, model in pairs)
    misses = sum(actual >= threshold > model for actual, model in pairs)
    false = sum(model >= threshold > actual for actual, model in pairs)
    return classification(hits, misses, false)


def classification(hits, misses, false):
    return dict(hits=hits, misses=misses, false=false, recall=hits / (hits + misses) if hits + misses else None,
                precision=hits / (hits + false) if hits + false else None)


def metrics(joined, crop='wheat'):
    both = {name: [(row['obs_' + name], row['model_' + name]) for row in joined if row['obs_' + name] is not None and row['model_' + name] is not None] for name in ('t', 'p')}
    temp, rain = both['t'], both['p']
    temps = product([{'gdd': [pair[index] for pair in temp], 'crop': crop} for index in range(2)])
    gdd = list(map(sum, temps))
    totals = [sum(pair[index] for pair in rain) for index in range(2)]
    mae = mean(abs(model - actual) for actual, model in temp) if temp else None
    classification_1mm = counts(rain)
    return dict(days=len(joined), t_n=len(temp), p_n=len(rain), t_mae=mae, temp_gate=len(temp) / len(joined) >= .9 and mae <= 2 and abs(gdd[1] - gdd[0]) <= max(30, .05 * gdd[0]),
                book_t_sum=[sum(pair[index] for pair in temp) for index in range(2)], crop=crop, crop_gdd=gdd, rain_mm=totals if rain else None,
                rain_total_gate=len(rain) / len(joined) >= .9 and abs(totals[1] - totals[0]) <= max(15, .20 * totals[0]),
                rain_day_gate=len(rain) / len(joined) >= .9 and classification_1mm['hits'] + classification_1mm['misses'] >= 10 and (classification_1mm['recall'] or 0) >= .8 and (classification_1mm['precision'] or 0) >= .8,
                rain_mae=mean(abs(model - actual) for actual, model in rain) if rain else None, rain_day=classification_1mm)


def joined_rows(site, period, observed, model, label):
    return [dict(site=site, day=day.isoformat(), observation=label,
                 obs_t=observed.get(day, (None, None))[0], obs_p=observed.get(day, (None, None))[1],
                 model_t=model.get(day, (None, None, None))[0], model_p=model.get(day, (None, None, None))[1],
                 model_wind=model.get(day, (None, None, None))[2]) for day in period]


def load_kansas(site):
    quality = {}
    for row in rows(RAW / f'ks-day-{site}.csv'):
        day = date.fromisoformat(row['TIMESTAMP'][:10]) - DAY
        assert row['TIMESTAMP'][11:] == '00:00:00' and row['STATION'] == site and day not in quality
        quality[day] = (numeric(row['TEMP2MAVG']), numeric(row['PRECIP']))
    return quality


def load_isd(station):
    temperatures = defaultdict(dict)
    for year in (2024, 2025):
        for row in rows(RAW / f'isd-{year}-{station}.csv'):
            utc = datetime.fromisoformat(row['DATE'])
            local = utc + HOUR * 8
            if row['REPORT_TYPE'] == 'FM-12' and utc.hour % 3 == 0 and utc.minute == 0:
                value, qc = row['TMP'].split(',')
                if qc in ('0', '1', '4', '5') and value != '+9999' and abs(int(value)) < 700:
                    temperatures[local.date()][local.hour] = int(value) / 10
    return {day: (mean(temperatures[day].values()) if len(temperatures[day]) >= 7 else None, None) for day in days(CN_START, CN_END)}


def historical():
    evidence, results, stations = [], {}, {}
    archive = read_json(RAW / 'ks-archive.json')
    assert len(archive) == len(KANSAS)
    for position, (site, start, end) in enumerate(KANSAS):
        assert archive[position]['utc_offset_seconds'] == -21600 and archive[position]['daily_units']['precipitation_sum'] == 'mm'
        period = days(date.fromisoformat(start), date.fromisoformat(end))
        obs = load_kansas(site)
        table = joined_rows(site, period, obs, meteo_daily(archive[position]), 'KS Mesonet fixed CST midnight')
        results[site] = {'period': [start, end], 'grid': [archive[position][key] for key in ('latitude', 'longitude', 'elevation')], **metrics(table)}
        evidence.extend(table)
        stations[site] = {day: value[1] for day, value in obs.items()}
    archive = read_json(RAW / 'cn-archive.json')
    for position, (site, station) in enumerate(CHINA):
        assert archive[position]['utc_offset_seconds'] == 28800
        main = meteo_daily(archive[position])
        obs = load_isd(station)
        model_hourly = hourly(archive[position], 'precipitation')
        period = days(CN_START, CN_END - DAY)
        windows_check = [abs(main[day][1] - rain_sum(model_hourly, day)) for day in period if rain_sum(model_hourly, day) is not None]
        table = joined_rows(site, period, obs, main, 'NOAA ISD: t=BJT 3-hour sample mean; AA precipitation rejected')
        results[site] = {'period': [str(period[0]), str(period[-1])], 'midnight_hourly_vs_daily_mae': mean(windows_check), **metrics(table)}
        evidence.extend(table)
    for site, file, checksum, temp_field, rain_field, windows in [
        ('gucheng', '2022年固城气象日统计数据.xls', '23642fdb6e87796f6d062e5b3922ff5f', 'T_probe_avg', 'Precipitation_Tot',
         [('Gucheng spring wheat window', '2022-01-01', '2022-06-10', 'wheat'), ('Gucheng summer maize window', '2022-06-20', '2022-09-30', 'corn')]),
        ('jinzhou', 'jinzhou-field.xlsx', 'bc4bebac375d46a1ab2daf612b03e100', 'Ta_1_AVG', 'Rain_TOT',
         [('Jinzhou spring maize window', '2014-05-01', '2014-09-30', 'corn')]),
    ]:
        raw = RAW / file
        assert hashlib.md5(raw.read_bytes()).hexdigest() == checksum
        observations = {}
        for row in rows(raw.with_suffix('.csv')):
            day = date(int(row['yyyy']), int(row['mm']), int(row['dd']))
            temperature, rain = numeric(row[temp_field]), numeric(row[rain_field])
            assert day not in observations
            observations[day] = (temperature if temperature is not None and -70 < temperature < 70 else None, rain if rain is not None and rain >= 0 else None)
        meteo = meteo_daily(read_json(RAW / f'{site}-archive.json'))
        for label, start, end, crop in windows:
            period = days(date.fromisoformat(start), date.fromisoformat(end))
            table = joined_rows(label, period, observations, meteo, 'ChinaFLUX published daily; day boundary not independently confirmed')
            results[label] = {'period': [start, end], **metrics(table, crop)}
            evidence.extend(table)
    assert hashlib.md5((RAW / 'luancheng-field.xlsx').read_bytes()).hexdigest() == '1ef31f5262005a88f7b493cca1cbecb0'
    observatory = {date.fromisoformat(row['date']): row for row in rows(RAW / 'luancheng-field-daily.csv')}
    model = meteo_daily(read_json(RAW / 'luancheng-archive.json'))
    for year in range(2014, 2018):
        for crop, start, end in [('wheat', date(year - 1, 10, 1), date(year, 6, 14)), ('corn', date(year, 6, 15), date(year, 9, 30))]:
            label = f'Luancheng {year} {crop}'
            period = days(start, end)
            results[label] = {'period': [str(start), str(end)]}
            for gauge in ('P-A', 'P-M'):
                observations = {}
                for day in period:
                    row = observatory.get(day, {})
                    temperature, rain = numeric(row.get('Ta')), numeric(row.get(gauge))
                    observations[day] = (temperature if temperature is not None and -70 < temperature < 70 else None,
                                         rain if rain is not None and rain >= 0 else None)
                table = joined_rows(label, period, observations, model, f'Luancheng Daily {gauge}; published cohort, exact daily cutoff not independently documented')
                results[label][gauge] = metrics(table, crop)
                evidence.extend(table)
    records_csv('v1-paired-days.csv', evidence)
    return results, stations


def differences(first, second):
    comparable = {day for day in first.keys() & second.keys() if None not in (*first[day], *second[day])}
    return {'paired_days': len(comparable), 'different_days': sum(first[day] != second[day] for day in comparable),
            **{field: max((abs(first[day][index] - second[day][index]) for day in comparable), default=None) for index, field in enumerate(('max_t_c', 'max_p_mm', 'max_wind_ms'))}}


def coordinates():
    points = read_json(OUT / 'v0-routing.json')['points']
    evidence = []
    for endpoint in ('archive', 'forecast'):
        payload = read_json(RAW / f'ab-{endpoint}.json')
        assert len(payload) == len(points) * 2
        for index, point in enumerate(points):
            corrected, unconverted = payload[index], payload[len(points) + index]
            grid_b = [corrected[key] for key in ('latitude', 'longitude', 'elevation')]
            grid_a = [unconverted[key] for key in ('latitude', 'longitude', 'elevation')]
            evidence.append(dict(endpoint=endpoint, point=point['id'], grid_a=grid_a, grid_b=grid_b, changed=grid_a[:2] != grid_b[:2], **differences(meteo_daily(unconverted), meteo_daily(corrected))))
    records_csv('v0-ab.csv', evidence)
    overlap = []
    for (site, _), old, recent in zip(CHINA, read_json(RAW / 'cn-overlap.json'), read_json(RAW / 'cn-recent.json'), strict=True):
        overlap.append(dict(site=site, **differences(meteo_daily(old), meteo_daily(recent))))
    recent_obs = []
    for site, archive, live in zip(HKO, read_json(RAW / 'hko-recent-archive.json'), read_json(RAW / 'hko-recent-forecast.json'), strict=True):
        assert archive['utc_offset_seconds'] == live['utc_offset_seconds'] == 28800
        archive_days, live_days = meteo_daily(archive), meteo_daily(live)
        obs = hko_rain(site)
        for day in sorted(archive_days.keys() & live_days.keys()):
            recent_obs.append(dict(site=site, day=str(day), obs_mm=obs.get(day), archive_mm=archive_days[day][1], recent_mm=live_days[day][1]))
    records_csv('v1-recent-hko.csv', recent_obs)
    return {'coordinate_ab': evidence, 'archive_vs_live_overlap': overlap, 'recent_hko_pairs': recent_obs}


def observed_events(series):
    events = {}
    for day in sorted(series):
        value = series[day]
        if value is None:
            continue
        if value >= 50:
            events.setdefault(day, []).append('storm')
        if value < 5 or series.get(day - DAY) is None or series[day - DAY] >= 5:
            continue
        duration = 0
        total = 0
        while series.get(day + DAY * duration) is not None and series[day + DAY * duration] >= 5:
            total += series[day + DAY * duration]
            duration += 1
        if duration >= 3 and total >= 30:
            events.setdefault(day, []).append('wet_spell')
    return events


def hko_rain(site):
    with (RAW / f'hko-{site}-2026.csv').open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.reader(stream)
        for _ in range(3):
            next(reader)
        return {date(*map(int, entry[:3])): 0 if entry[3] == 'Trace' else numeric(entry[3])
                for entry in reader if len(entry) >= 5 and entry[0].isdigit() and entry[4].strip() == 'C'}


def forecast_verification(stations, cohort='kansas'):
    evidence, candidates, all_cases, rejected = [], [], [], []
    runs = {}
    order = RUN_ORDER if cohort == 'kansas' else HKO
    prefix = 'full-run-' if cohort == 'kansas' else 'hko-run-'
    offset = -6 if cohort == 'kansas' else 8
    input_windows = [(site, date.fromisoformat(harvest) - 21 * DAY, date.fromisoformat(harvest)) for site, _, harvest in KANSAS]
    if cohort == 'hko':
        stations = {site: hko_rain(site) for site in HKO}
        input_windows = [(site, date(2026, 5, 18), date(2026, 9, 30)) for site in HKO]
    for filename in sorted(RAW.glob(f'{prefix}*.json')):
        issue = datetime.fromisoformat(filename.stem.removeprefix(prefix))
        payload = read_json(filename)
        assert len(payload) == len(order) and all(item['utc_offset_seconds'] == 0 for item in payload)
        runs[issue.date()] = {site: hourly(item, 'precipitation') for site, item in zip(order, payload, strict=True)}
        assert all(min(values) == issue for values in runs[issue.date()].values())
    assert len(runs) == (57 if cohort == 'kansas' else 135)
    for site, season_start, harvest in input_windows:
        observations = stations[site]
        observed = observed_events(observations)
        for decision in days(season_start, harvest - DAY):
            if decision not in runs:
                rejected.append(dict(site=site, decision=str(decision), reason='run absent'))
                continue
            series = runs[decision][site]
            issued = datetime.combine(decision, datetime.min.time())
            cutoff = datetime.combine(decision, datetime.min.time()) + (18 - offset) * HOUR
            assert issued < cutoff
            upcoming = {day: rain_sum(series, day, offset) for day in days(decision + DAY, decision + 10 * DAY)}
            if any(value is None for value in upcoming.values()):
                rejected.append(dict(site=site, decision=str(decision), reason='missing forecast accumulation in day 1–10'))
                continue
            all_cases.append(dict(day=str(decision), days=[dict(date=str(day), p=math.floor(amount * 10 + .5 + 1e-9) / 10) for day, amount in upcoming.items()]))
            candidates.append((site, harvest, decision, observations, observed, upcoming, issued, cutoff))
    for result, (site, harvest, decision, obs, events, upcoming, issued, cutoff) in zip(product(all_cases), candidates, strict=True):
        first_alert = result['rain']
        for lead in (1, 3):
            target = decision + lead * DAY
            if target > harvest:
                continue
            truth = events.get(target, [])
            context = [obs.get(target + DAY * offset) for offset in (-1, 0, 1, 2)]
            eligible = None not in context
            predicted = bool(first_alert and first_alert['start'] == str(target))
            evidence.append(dict(site=site, decision=str(decision), issue_utc=issued.isoformat(), cutoff_utc=cutoff.isoformat(), lead=lead, target=str(target),
                                 obs_mm=obs.get(target), fc_mm=upcoming[target], observation_context_complete=eligible, obs_event='+'.join(truth), fc_event=predicted,
                                 fc_first_alert=first_alert['start'] if first_alert else '', simulated_task=result['wouldSave']['title'] if result['wouldSave'] else ''))
    records_csv(f'v2-{cohort}-decisions.csv', evidence)
    results = {}
    for lead in (1, 3):
        sample = [row for row in evidence if row['lead'] == lead and row['observation_context_complete']]
        event_days = sorted({date.fromisoformat(row['target']) for row in sample if row['obs_event']})
        groups = sum(index == 0 or day - event_days[index - 1] > 2 * DAY for index, day in enumerate(event_days))
        hits = sum(bool(row['obs_event']) and row['fc_event'] for row in sample)
        misses = sum(bool(row['obs_event']) and not row['fc_event'] for row in sample)
        false = sum(not row['obs_event'] and row['fc_event'] for row in sample)
        rain = [(row['obs_mm'], row['fc_mm']) for row in sample]
        results[lead] = dict(decisions=len(sample), temporal_clusters=groups, storm_misses=sum('storm' in row['obs_event'] and not row['fc_event'] for row in sample),
                             storm_cases=sum('storm' in row['obs_event'] for row in sample), **classification(hits, misses, false), daily_rain=counts(rain), daily_mae=mean(abs(obs - fc) for obs, fc in rain))
    missing_case = dict(day='2026-06-01', days=[dict(date=day, p=11) for day in ('2026-06-02', '2026-06-04', '2026-06-05')])
    inactive_case = dict(missing_case, stage='fill')
    contiguous = dict(day='2026-06-01', days=[dict(date=day, p=11) for day in ('2026-06-02', '2026-06-03', '2026-06-04')])
    negative, inactive, positive, done, dismissed, suppressed, edited, closed = product([
        missing_case, inactive_case, contiguous, dict(contiguous, taskState={'status': 'done'}), dict(contiguous, taskState={'status': 'dismissed'}),
        dict(contiguous, suppressed=True), dict(contiguous, taskState={'status': 'open', 'userDue': True, 'dueStart': '2026-06-09', 'dueEnd': '2026-06-10'}),
        dict(contiguous, seasonState='harvested'),
    ])
    assert negative['wouldSave'] and positive['wouldSave']
    assert all(case['wouldSave'] is None for case in (inactive, done, dismissed, suppressed, closed))
    assert edited['wouldSave']['dueStart'] == '2026-06-09' and edited['wouldSave']['dueEnd'] == '2026-06-10'
    return {'runs': len(runs), 'leads': results, 'rejected': rejected, 'gap_case': negative,
            'rule_controls': dict(immature=inactive, contiguous=positive, done=done, dismissed=dismissed, suppressed=suppressed, manual_due=edited, closed=closed)}


def manifest():
    names = ('ab-archive.json', 'ab-forecast.json', 'ks-archive.json', 'cn-archive.json', 'cn-overlap.json', 'cn-recent.json', 'hko-recent-archive.json', 'hko-recent-forecast.json', 'gucheng-archive.json', '2022年固城气象日统计数据.xls', '2022年固城气象日统计数据.csv', 'jinzhou-field.xlsx', 'jinzhou-field.csv', 'jinzhou-archive.json', 'luancheng-field.xlsx', 'luancheng-field-daily.csv', 'luancheng-archive.json')
    inputs = [RAW / name for name in names] + list(RAW.glob('full-run-*.json')) + list(RAW.glob('hko-run-*.json')) + [RAW / f'hko-{site}-2026.csv' for site in HKO] + [RAW / f'ks-day-{site}.csv' for site, *_ in KANSAS] + [RAW / f'isd-{year}-{station}.csv' for _, station in CHINA for year in (2024, 2025)]
    return {str(file.relative_to(OUT)): hashlib.sha256(file.read_bytes()).hexdigest() for file in sorted(inputs)}


if __name__ == '__main__':
    v0 = coordinates()
    v1, rains = historical()
    v2 = {'kansas': forecast_verification(rains), 'hko': forecast_verification(rains, 'hko')}
    result = dict(v0=v0, v1=v1, v2=v2, input_sha256=manifest())
    report('results.json', result)
    print(json.dumps(dict(v1=v1, v2=v2, overlap=v0['archive_vs_live_overlap'], changed=[entry for entry in v0['coordinate_ab'] if entry['changed']]), indent=2))
