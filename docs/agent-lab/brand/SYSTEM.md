# Attunia Brand Extension System

> Soft Healthcare · Work–Life 调律 · 平面构成一致性优先  
> 母版参考：`public/brand/attunia-splash.png` / `attunia-cover.png` / `attunia-purpose.png`  
> 生图通道：MiniMax `image-01`（`mmx`）· 2026-09-06

---

## 01 — Identity strategy

Attunia 的视觉不是「冥想 App 的紫光球」，而是**科学图表 × 柔软调律**：像一张安静的测量图纸，把脑的状态画成可跟随的几何。品牌气质：**精确、柔和、有负空间、有触感颗粒**。每一次延展都必须让人一眼认出是同一套平面系统，而不是换皮插画。

一句话：**用薄线、轨道、节点与半透明色块，把「收束 / 静持 / 逸散」画成可复用的平面语法。**

---

## 02 — Planar grammar（平面构成语法）

| 元素 | 规则 | 勿做 |
|---|---|---|
| **底** | 深炭黑 / 近黑 `#0A0A0A`–`#121212`，细胶片颗粒 | 纯平纯黑、霓虹网格、赛博紫 |
| **线** | 极细奶油色技术线；同心圆、椭圆轨道、十字准星、刻度弧 | 粗描边、手绘涂鸦、3D 挤出 |
| **块** | 半透明扇形 / 弧带：鼠尾草青绿、芥末金、雾珊瑚 | 高饱和渐变球、玻璃拟态卡片堆 |
| **点** | 珊瑚 / 蜜桃色实心节点，作焦点与交互暗示 | 彩虹粒子烟花 |
| **核** | 柔光椭圆或内含花式几何的球体（purpose 系） | 写实大脑照片、血腥解剖 |
| **空间** | 上 2/3 信息密度，下 1/3 留白；对称或弱轴对称 | 满版填塞、仪表盘式多卡片 |

**三态母题（可映射产品交互）：**

1. **收束** — 轨道收紧、节点向中心、色块重叠加深  
2. **静持** — 准星锁定、颗粒微振、负空间扩大  
3. **逸散** — 弧带打开、线变虚、节点外漂  

---

## 03 — Color tokens

| Token | Hex | 用途 |
|---|---|---|
| `void` | `#0A0A0A` | 底 |
| `ink` | `#F2EBE3` | 正文 / 线 |
| `mute` | `#9A8F86` | 次级字 |
| `sage` | `#8FA89A` / `#7A9E90` | 冷静、吸气、调律 |
| `mustard` | `#C4A35A` | 暖弧、静持微光 |
| `coral` | `#E8A07A` / clay `#FF6B4A`（UI 强调可更亮） | 节点、CTA、关键刻度 |
| `foam` | `#D8E8E0` | 柔核高光 |

UI 产品内可继续用 testingLab 的 clay/sage/tungsten；**对外品牌平面**优先上表偏灰的 sage/mustard/coral，避免过饱和。

---

## 04 — Typography

- **Display：** Instrument Serif（或同等现代衬线）— 开屏、海报大字、章节名  
- **UI / 说明：** DM Sans — 标签、正文、meta  
- 字距：品牌名 `ATTUNIA` 可微加 tracking；避免全大写堆砌 eyebrow  
- 中文短句用宋体感或干净无体，不与 Display 抢戏  

---

## 05 — Logo direction

- **主锁：** Wordmark `Attunia` + 可选「轨道核」符号（同心圆 + 单珊瑚节点）  
- **符号：** 可从 splash 的椭圆核 / purpose 的几何球提炼，保持**线稿平面**，不做立体 logo  
- **禁止：** 莲花、粉紫渐变、脑电波形当 logo、过于医疗十字  

---

## 06 — Extension set（本批物料）

| ID | 文件 | 比例 | 用途 |
|---|---|---|---|
| E01 | `e01-monogram.png` | 1:1 | 符号 / App icon 方向 |
| E02 | `e02-wordmark-poster.png` | 3:4 | 品牌海报锁 |
| E03 | `e03-pattern-sheet.png` | 1:1 | 表面 / 包装纹样板 |
| E04 | `e04-social-square.png` | 1:1 | 社媒封面 |
| E05 | `e05-pitch-hero.png` | 16:9 | Pitch / 官网英雄 |
| E06 | `e06-stationery.png` | 16:9 | 信纸 / 名片平面构图 |
| E07 | `e07-scene-motif-grid.png` | 1:1 | 六景母题九宫格方向 |
| E08 | `e08-device-ritual.png` | 3:4 | 戴环校准仪式感静帧 |

生成提示共享同一段 **STYLE BIBLE**（见 `PROMPTS.md`），保证平面构成一致。

---

## 07 — Do / Don't

**Do：** 颗粒底、薄线轨道、半透明色楔、珊瑚节点、大留白、科学图表感  
**Don't：** 紫蓝 AI 辉光、3D 玻璃球、写实头环产品棚拍喧宾夺主、可爱插画人物、信息仪表盘

---

## 08 — Skills 使用

本批执行参考：

- `brand-identity` — 身份简报结构  
- `graphic-designer` — 平面延展  
- `critique-brand-consistency` — 出图后一致性复核  
- 既有：`frontend-design` / `design-taste-frontend` / `high-end-visual-design` / `imagegen-frontend-*`
