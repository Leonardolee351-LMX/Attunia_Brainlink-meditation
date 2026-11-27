# 线上预览：GitHub Pages vs 完整 Agent 原型

## 一句话结论

| 目标 | 怎么做 |
|---|---|
| **只看静态 UI 壳**（开屏/页面骨架） | GitHub Pages 可以（必须部署 `vite build` 产物，不是源码） |
| **线上可点、可聊、Agent/LLM/TTS 真跑** | **不能**单靠 Pages；要部署 **Node 全栈**（本仓已有 `npm run build && npm start`） |

GitHub Pages **只托管静态文件**，不会执行 `api/` 里的 Node。Attunia 的 tRPC、会诊、对话、TTS 都在后端，所以「Agent 运作 + 线上可预览」= 前端静态资源 + **同一台/另一个 Node 服务**。

---

## 为什么 Pages 现在仍像打不开？

常见三种情况：

1. **仍在发源码 `index.html`**（`<script src="/src/main.tsx">`）→ 白屏  
2. **Settings → Pages** 还勾着 “Deploy from a branch / main”，把 Actions 产物盖掉  
3. **静态壳出来了，但 `/api/trpc` 404** → 页面能进，对话/会诊挂（这是预期，除非接了后端）

正确 Pages 设置：

- Source = **GitHub Actions**（不要 Deploy from branch）  
- Workflow = `.github/workflows/deploy-pages.yml`  
- URL：https://leonardolee351-lmx.github.io/Attunia_Brainlink-meditation/

请在浏览器打开后 **F12 → Network**：  
- 若请求的是 `/src/main.tsx` → 仍是错误部署  
- 若是 `/Attunia_Brainlink-meditation/assets/index-*.js` → 静态构建已生效  

---

## 想要「Agent 也运作」的推荐架构

本仓库生产模式已经是 **一体**：

```text
浏览器  →  同一域名
            ├─ /          静态 SPA（dist/public）
            └─ /api/trpc  Hono + Agent + LLM
```

本地等价：

```bash
npm run build
npm start   # 读 PORT，默认 3000
```

### 方案 A（推荐）：Render / Railway / Fly 部署全栈

把整个 Node 服务挂到公网，一个 URL 就能预览 + 调 Agent。

环境变量至少需要（按你现有 `api/lib/env` / `config`）：

- LLM API Key（奇绩等，**勿写进 git**；在托管面板配 Secrets）
- `NODE_ENV=production`
- `PORT`（平台通常自动注入）

注意：

- **脑电串口桥**仍依赖本机设备，公网演示一般用模拟/录像态，不要把原始脑电送进外部 LLM。  
- Soft Healthcare 口径照旧：调节，不诊疗。

### 方案 B：Pages 前端 + 后端另挂

1. Pages 继续发静态壳  
2. Railway/Render 只跑 `dist/boot.js`  
3. 前端 `trpc` 的 `url` 改成 `https://你的-api.xxx/api/trpc`（要处理 CORS）

改动面比方案 A 大，不如直接全栈。

### 方案 C：仅路演静态页

不需要 Agent 时，用 [`docs/agent-lab/pitch/index.html`](./pitch/index.html) 即可（纯静态）。

---

## 你该选哪条？

- **投资人/评委「点开链接就能用产品」** → 方案 A（全栈 Node 主机）  
- **只要品牌页/PPT 能打开** → Pages 静态 or pitch HTML  
- **既要 Pages 又要 LLM** → 技术上可以（方案 B），但运维多一倍，不建议起步就拆  

若要我下一步直接加 **Render/Railway 一键配置**（`Dockerfile` 或 `render.yaml`），说一声用哪家平台即可。
