const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const target = path.resolve(process.argv[2] || root);
const relative = path.relative(root, target);
const env = process.env.PLOT_WALK_TEST_ENV;
const appid = process.env.PLOT_WALK_TEST_APPID;
const productionEnv = 'cloud1-d5gzevmwkdff99eb5';
const project = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
if (!relative.startsWith('..' + path.sep) || fs.existsSync(target) ||
  fs.realpathSync(path.dirname(target)) !== path.dirname(target)) {
  console.error('Pass a new absolute staging path outside the project.');
  process.exit(1);
}
if (process.env.PLOT_WALK_PERMISSION_CONFIRMED !== '1') {
  console.error('Confirm actual AppID continuous location access before staging the pilot.');
  process.exit(1);
}
if (!env || !/^[a-z0-9-]{3,80}$/.test(env) || env === productionEnv) {
  console.error('Set PLOT_WALK_TEST_ENV to an authorized non-production CloudBase environment.');
  process.exit(1);
}
if (!appid || !/^wx[0-9a-f]{16}$/.test(appid) || appid === project.appid) {
  console.error('Set PLOT_WALK_TEST_APPID to an authorized separate AppID with continuous location access.');
  process.exit(1);
}
const appSource = fs.readFileSync(path.join(root, 'miniprogram/app.js'), 'utf8');
const envLine = "const CLOUD_ENV = '" + productionEnv + "';";
if (appSource.split(envLine).length !== 2) throw new Error('Cannot locate unique cloud environment.');

fs.mkdirSync(target);
fs.cpSync(path.join(root, 'miniprogram'), path.join(target, 'miniprogram'), { recursive: true,
  filter: source => !['tests', 'project.config.json', 'project.private.config.json'].includes(path.basename(source)) });
fs.writeFileSync(path.join(target, 'project.config.json'), JSON.stringify({ ...project, appid }, null, 2) + '\n');
const appPath = path.join(target, 'miniprogram/app.json');
const app = JSON.parse(fs.readFileSync(appPath, 'utf8'));
app.requiredPrivateInfos = [...new Set([...app.requiredPrivateInfos, 'startLocationUpdate', 'onLocationChange'])];
app.permission['scope.userLocation'].desc = '用于当前位置天气、地块选点和你主动开始的前台绕地';
fs.writeFileSync(appPath, JSON.stringify(app, null, 2) + '\n');
fs.writeFileSync(path.join(target, 'miniprogram/app.js'), appSource.replace(envLine, "const CLOUD_ENV = '" + env + "';"));
fs.copyFileSync(path.join(__dirname, 'plot-walk-pilot.js'), path.join(target, 'miniprogram/subpackages/plot/lib/plot-walk.js'));
console.log(target);
