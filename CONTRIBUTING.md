# 参与贡献

感谢愿意花时间改进这个工具。以下是几条约定，主要是为了让改动好审、好回滚。

## 开发环境

```bash
npm install
npm run dev        # Vite + Electron 开发模式
npm test           # 判定逻辑 / 数据库 / 接口 / 时间工具的回归测试
npm run build      # 只构建渲染层
npm run build:win  # 完整打包到 release/
```

Node.js >= 18，仅支持 Windows（依赖读取 `LocalLow` 下的游戏日志）。

## 提交前请确认

```bash
npm test && npm run build
```

涉及同步、账号切换、图表、时间线、导出的改动，还需要在真实游戏环境手动跑一遍。CI 只保证能构建，保证不了这些。

## 代码风格

- JavaScript + React 函数组件，不用 TypeScript
- 2 空格缩进、单引号、**不写分号**
- 组件用 PascalCase（`GameSelector.jsx`），工具模块用小驼峰或短横线（`utils.js`、`config.js`）
- IPC 通道名保持动作导向、语义稳定，不要随意改名

## 提交信息

用 Conventional Commits 风格的短前缀，祈使句，一个提交只做一件事：

```
fix: 适配绝区零 gacha-v3 抽卡页地址
feat: 自动识别当前游戏并跟随切换
ci: 修正 7z 包内多出一层目录并校验产物布局
```

## 提交 PR

- 填完 PR 模板，尤其是「验证方式」和「影响面」两节
- 界面改动附前后对比截图
- 涉及 `electron/db.js` 的改动必须说明数据结构或迁移影响

## 不要提交这些

`.gitignore` 已屏蔽，但提交前仍建议 `git status` 确认一遍：

- `data/`、`*.db`（含你的抽卡记录与 authkey）
- `dist/`、`release/`
- 游戏日志、`output_log.txt` 之类
- 本地工具配置（`.claude/`、`AGENTS.md`、`CLAUDE.md`）

## 关于 authkey

工具的 authkey 只从本机游戏日志读取，不上传。提交 issue 或日志时请删掉 `authkey=` 后面的长串，那是等同于账号登录态的凭证。
