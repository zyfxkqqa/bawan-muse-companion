<div align="center">

# 🌙 角色陪伴系统

### 给你的 Muse 一间衣橱、一本相册，和一段可以接着讲的故事

**单空间 · 七页签 · 支线双入口 · 主动找你 · 语音开关**

[![版本](https://img.shields.io/badge/版本-v1.1.0-b76e79)](#-文档索引)
[![形态](https://img.shields.io/badge/形态-单空间七页签-8a5a44)](#-七个页签)
[![语音](https://img.shields.io/badge/语音-Fish%20s3--pro--free-5a7a5a)](#-声音)
[![备份](https://img.shields.io/badge/备份-本地%20·%20Drive%20待接-7a6a9a)](#-备份)

<a href="https://discord.gg/XyyVZTNTd"><img src="https://img.shields.io/badge/Discord-交流群-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord 交流群"></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://t.me/jspbjl"><img src="https://img.shields.io/badge/Telegram-交流群-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Telegram 交流群"></a>

[一分钟安装](#-一分钟安装)　·　[七个页签](#-七个页签)　·　[支线怎么玩](#-支线双入口)　·　[实机图](#-实机图)　·　[常见问题](#-常见问题)　·　[文档](#-文档索引)

<a href="assets/screens/album.jpg"><img src="assets/screens/album.jpg" width="31%" alt="相册"></a>
<a href="assets/screens/wardrobe.jpg"><img src="assets/screens/wardrobe.jpg" width="31%" alt="衣橱"></a>
<a href="assets/screens/scenes.jpg"><img src="assets/screens/scenes.jpg" width="31%" alt="场景"></a>

<sub>相册　·　衣橱　·　场景　——　截图为示例角色「林知遥」，名字长相声音都可换</sub>

</div>

---

> 聊到下班时，想知道她今天穿了什么；过几天翻到那张照片，还能找到当时那套衣服，接着聊起那天的事。
>
> 这就是这个系统做的事：**角色有状态、有记忆、有衣橱相册，也能另开一段故事。**

| 你想要的 | 系统怎么给 |
| :--- | :--- |
| 她记得你 | 关联记忆五层 + 状态足迹，逐条可见可改 |
| 她有生活 | 角色面板实时状态：位置 / 心情 / 活动 / 表情 / 穿着 |
| 她会找你 | 主动联系真定时，安静时段、冷却、顺延、一键停 |
| 她有声音 | Fish 声线库在线搜，回复先文字后附语音，开关控制 |
| 故事能另开 | 支线二选一：空间内聊，或另开专属旁聊亲自聊 |
| 数据不丢 | 本地备份真落盘核实，快照可恢复演练 |

> [!NOTE]
> **通用系统，人物不固定。** 林知遥只是模板示例。名字、长相、声音、城市、性格、开关，安装时由你定，代码与文档不写死任何角色。

---

## 🚀 一分钟安装

把下面这段发给你的 Muse：

```text
帮我装好「角色陪伴系统」，装过就直接更新，保留原来的角色、照片、声线、记忆和开关。
解压 dist/skill.zip，把技能放进自定义技能目录，加载 SKILL.md 按步骤开始。
新建角色发我一张「角色基本资料」表单一次填完，参考图我单独发。
七个页签直接搭好并自查。Fish Audio 配好只用免费模型 s3-pro-free，配好发一句试听。
全局显示名和头像不要改成角色名——全局是全局，空间是空间。
装好了告诉我怎么开始玩。
```

<details>
<summary><strong>安装时它会做什么？（点开看）</strong></summary>

1. **读已有资料**——有角色直接关联保留，没有才发表单新建。
2. **建单空间七页签**——面板 / 声音 / 衣橱 / 相册 / 场景 / 故事 / 备份，单一数据源联动。
3. **配语音**——已有 Fish 账号沿用，缺密钥才创建存保险库，只用 `s3-pro-free`。
4. **问附加规则**——可一键套用模板，也可挑几条或跳过，你的设定优先。
5. **自查后打招呼**——核对状态、穿着、声线、开关，再告诉你怎么玩。

</details>

---

## 🗂 七个页签

一个空间，顶部七页签，数据只存一处、改一处处处同步。

| 页签 | 干什么 | 你可以这样说 |
| :---: | :--- | :--- |
| 🪞 **角色面板** | 此刻状态、记忆、足迹、规则、开关 | “我下午开会，六点以后再来找我。” |
| 🎙 **声音** | 试听台 / 声线 / 参数，在线搜 Fish 声线库 | “搜搜温柔的女声，各说一句晚安我听听。” |
| 👗 **衣橱** | 当前穿着、全部服装、资产库 | “把今天这套收好，叫‘周五下班’。” |
| 📷 **相册** | 照片视频、封面、最爱、回收站、批量操作 | “把江边那张设成封面。” |
| 🏠 **场景** | 常去地点、场景图自动生成 | “记住这间客厅傍晚的光。” |
| 📖 **故事** | 支线列表、拟草稿、双入口开启 | “另开一段：雨天书店第一次见面。” |
| 💾 **备份** | 手动 / 自动本地备份、快照恢复 | “帮我备份一次，核对落盘。” |

**联动示例：** 你说“今晚去江边，穿上次那件白衬衫” → 面板记去处、衣橱换当前穿着、场景选江边 → 拍了照自动进相册 → 过几天翻到，故事接着聊。

---

## 📖 支线双入口

故事支线有两种聊法，**二选一，也能中场切换**：

<table>
<tr>
<td width="50%" valign="top">

### ① 空间内聊
就在故事页对话框里聊，快、轻。
适合随手开一段、试设定。

</td>
<td width="50%" valign="top">

### ② 另开专属旁聊 ⭐
点「开启支线」自动另开一个旁聊，
**你的 Muse 本人亲自聊**，她主动开场打招呼。
专属私密空间：去掉全局设定，只带这条支线和角色本身。

</td>
</tr>
</table>

> 💡 **中场转旁聊：** 空间里聊到一半想认真聊，点「在已聊基础上开旁聊」，已聊记录和当前地点 / 穿着 / 情绪 / 进度一起带过去，接着聊不从头。

照片按具体情景定视角：她一个人独处发给你是自拍，要看全身穿搭才是全身。质问照片只回答不乱发图，绝不文字冒充发图。

---

## 🎙 声音

- **在线搜声线**：声音页搜 Fish 公开库（温柔 / 御姐 / 学姐…），试听后一键加进、定为她的声音。
- **多服务可选**：Fish / Speechify / Inworld / Gemini / edge-tts，按当前声线所属服务调用。
- **语音开关**：开着回复先文字后附语音条，关着只出文字不耗额度。旁聊里直接说“开语音 / 关语音”也能控制。
- **参数可调**：语速、音量、情绪胶囊，试听台即时听。

## 💌 主动找你

真定时触发，不是假主动：程度、时段、安静时段、冷却、每天上限、顺延、去重、一键停全有。刚聊完不打扰，你说忙就顺延。开关和程度在角色面板改，当前值由你定。

## 💾 备份

手动备份真落盘并核哈希，自动备份开关默认关、你自己开，超保留天数旧备份真删。**Drive 暂未接通，先本地备份**，界面如实标注，不假装已上云。快照支持删除后恢复演练。

---

## 🖼 实机图

13 张实机原图 + 2 张合并版截图，点开看大图。截图为示例角色，安装后换成你的角色。

### 合并版单空间七页签（当前形态）
<div align="center">
<a href="assets/screens/merged-mobile.png"><img src="assets/screens/merged-mobile.png" width="31%" alt="合并版手机端"></a>
<a href="assets/screens/merged-desktop.png"><img src="assets/screens/merged-desktop.png" width="62%" alt="合并版桌面端"></a>
<br><sub>合并版手机端　·　合并版桌面端</sub>
</div>

### 她在哪里，什么时候来找你
<div align="center">
<a href="assets/screens/spaces.jpg"><img src="assets/screens/spaces.jpg" width="31%" alt="空间列表"></a>
<a href="assets/screens/profile.jpg"><img src="assets/screens/profile.jpg" width="31%" alt="角色面板"></a>
<a href="assets/screens/contact.jpg"><img src="assets/screens/contact.jpg" width="31%" alt="主动联系"></a>
<br><sub>空间列表　·　此刻状态　·　主动联系</sub>
</div>

### 记得昨天，也能另讲一个故事
<div align="center">
<a href="assets/screens/history.jpg"><img src="assets/screens/history.jpg" width="31%" alt="状态足迹"></a>
<a href="assets/screens/memories.jpg"><img src="assets/screens/memories.jpg" width="31%" alt="关联记忆"></a>
<a href="assets/screens/stories.jpg"><img src="assets/screens/stories.jpg" width="31%" alt="故事空间"></a>
<br><sub>状态足迹　·　关联记忆　·　故事空间</sub>
</div>

### 给她挑个声音
<div align="center">
<a href="assets/screens/voice-search.jpg"><img src="assets/screens/voice-search.jpg" width="31%" alt="在线搜声线"></a>
<a href="assets/screens/voice.jpg"><img src="assets/screens/voice.jpg" width="31%" alt="试听台"></a>
<a href="assets/screens/voice-settings.jpg"><img src="assets/screens/voice-settings.jpg" width="31%" alt="声音参数"></a>
<br><sub>在线搜声线　·　试听台　·　声音参数</sub>
</div>

### 备份记录
<div align="center">
<a href="assets/screens/backup.jpg"><img src="assets/screens/backup.jpg" width="31%" alt="备份记录"></a>
<br><sub>最近备份与下次时间</sub>
</div>

---

## ❓ 常见问题

**已经有角色了，会覆盖吗？**
不会。直接关联已有角色，保留照片、衣橱、声线、记忆、故事和开关，只补缺项。

**全局名字头像会被改成角色吗？**
不会。全局是全局，空间是空间，显示名头像不随角色改。

**支线旁聊和主聊会串吗？**
不会。支线旁聊是专属私密空间，只带支线设定，聊完关掉即可，主线不受影响。

**语音费钱吗？**
Fish 只用免费模型 `s3-pro-free`。语音开关关着就只出文字，不生成不耗额度。

**备份到哪？**
先本地备份真落盘核实。Drive 未接通前不假装上云，接通后在备份页选文件夹和时间。

**怎么确认面板真的连起来了？**
聊天里换件衣服，去看面板和衣橱是否同步；发张自拍看是否进相册；刷新后还在，就通了。

---

## 📚 文档索引

| 文档 | 内容 |
| :--- | :--- |
| [SKILL.md](SKILL.md) | 技能入口：安装、升级、日常联动规则 |
| [prompts/](prompts/) | 七页签与初始化、风格、语音、规则模板 |
| [source/merged-space-v1.1.0/](source/merged-space-v1.1.0/) | 合并版源码 |

<details>
<summary><strong>技能文件清单</strong></summary>

| 文件 | 用途 |
| :--- | :--- |
| [character-init.md](prompts/character-init.md) | 新建 / 关联角色 |
| [role-panel.md](prompts/role-panel.md) | 角色面板 |
| [voice.md](prompts/voice.md) | 声音 |
| [wardrobe.md](prompts/wardrobe.md) | 衣橱 |
| [album.md](prompts/album.md) | 相册 |
| [scenes.md](prompts/scenes.md) | 场景 |
| [story-space.md](prompts/story-space.md) | 故事空间 |
| [backup-panel.md](prompts/backup-panel.md) | 备份 |
| [style-guide.md](prompts/style-guide.md) | 配色字体排版 |
| [fish-audio-setup-prompt.md](prompts/fish-audio-setup-prompt.md) | Fish 配置 |
| [owner-rules.md](prompts/owner-rules.md) | 可选相处规则模板 |

</details>

---

<div align="center">

**当前版本 v1.1.0** · 单空间七页签合并版 


原项目由 [@0xbawan](https://github.com/zkilxx/bawan-muse-companion) 开源，本仓库在其基础上合并重构，感谢原作者。

</div>
