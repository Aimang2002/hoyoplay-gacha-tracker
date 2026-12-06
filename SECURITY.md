# 安全策略

## 报告问题

发现安全或隐私相关问题时**不要开公开 issue**，请走 GitHub 的私密渠道：

https://github.com/Aimang2002/hoyoplay-gacha-tracker/security/advisories/new

## 本工具的敏感面

这个工具会在本机读取游戏日志以取得 authkey，用来请求米哈游官方抽卡记录接口。因此以下几点属于敏感范围：

- **authkey 泄露**：authkey 等同于账号的临时登录凭证，泄露即可被他人拉取抽卡记录
- **数据外传**：工具应当只在本地读写，任何把 `data/gacha.db` 或日志上传的行为都是缺陷
- **任意代码执行**：日志解析、路径拼接若可被构造内容利用，属于严重问题
- **渲染进程越权**：破坏了 `contextIsolation`、放开 `nodeIntegration`、或让页面可导航到外部站点

## 支持范围

只对最新 Release 版本提供修复。旧版本的问题请先升级确认。
