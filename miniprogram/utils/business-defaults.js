module.exports = {
  "cost": {
    "agri": [
      "种子",
      "农药",
      "化肥",
      "其他"
    ],
    "mach": [
      "播种",
      "飞防",
      "收获",
      "运输",
      "其他"
    ],
    "trans": [
      "拉粮",
      "运输",
      "其他"
    ],
    "labor": [
      "按天用工"
    ],
    "asset": [
      "购买机械",
      "土地流转",
      "其他"
    ]
  },
  "income": [
    "卖粮",
    "补贴",
    "土地租金",
    "农机服务",
    "保险赔付",
    "其他"
  ],
  "log": [
    {
      "name": "播种",
      "color": "#B0882A",
      "costCat": "mach",
      "costSub": "播种",
      "fields": [
        "mat",
        "machine",
        "area"
      ],
      "matType": "种子"
    },
    {
      "name": "施肥",
      "color": "#2E5B34",
      "costCat": "agri",
      "costSub": "化肥",
      "fields": [
        "mat",
        "machine",
        "area"
      ],
      "matType": "化肥"
    },
    {
      "name": "打药",
      "color": "#6B8E23",
      "costCat": "agri",
      "costSub": "农药",
      "fields": [
        "pest",
        "mat",
        "machine",
        "area"
      ],
      "matType": "农药"
    },
    {
      "name": "浇水",
      "color": "#2F6F9F",
      "costCat": "labor",
      "costSub": "",
      "fields": [
        "area",
        "moisture"
      ],
      "matType": ""
    },
    {
      "name": "机械作业",
      "color": "#C98B1E",
      "costCat": "mach",
      "costSub": "",
      "fields": [
        "machine",
        "area"
      ],
      "matType": ""
    },
    {
      "name": "除草",
      "color": "#8A6D3B",
      "costCat": "labor",
      "costSub": "",
      "fields": [
        "mat",
        "area"
      ],
      "matType": "农药"
    },
    {
      "name": "巡田",
      "color": "#5E6656",
      "costCat": "",
      "costSub": "",
      "fields": [
        "growth",
        "pest",
        "moisture"
      ],
      "matType": ""
    },
    {
      "name": "病虫害观察",
      "color": "#B0476E",
      "costCat": "",
      "costSub": "",
      "fields": [
        "pest",
        "growth"
      ],
      "matType": ""
    },
    {
      "name": "收获",
      "color": "#C4532B",
      "costCat": "mach",
      "costSub": "收获",
      "fields": [
        "machine",
        "area"
      ],
      "matType": ""
    },
    {
      "name": "其他",
      "color": "#9A8F7A",
      "costCat": "",
      "costSub": "",
      "fields": [],
      "matType": ""
    }
  ],
  "templates": [],
  "stock": [],
  "stockMoves": [],
  "stockInit": false,
  "recurring": [],
  "logStock": true,
  "accounts": [
    {
      "key": "cash",
      "name": "现金",
      "init": 0
    },
    {
      "key": "wechat",
      "name": "微信",
      "init": 0
    },
    {
      "key": "alipay",
      "name": "支付宝",
      "init": 0
    },
    {
      "key": "bank",
      "name": "银行卡",
      "init": 0
    },
    {
      "key": "other",
      "name": "其他",
      "init": 0
    }
  ],
  "accountsVer": 2
};
