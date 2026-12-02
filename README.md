# 句标 · CueMargin

句标是一个 YouTube 学习扩展。播放时可以在画面里看双语字幕，遇到跟不上的句子，再打开学习台定位原文、回看片段或写笔记。

## 安装和使用

[下载最新安装包](https://github.com/Riken0321/cue-margin/releases/latest)

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择项目的 `extension` 目录。使用安装 ZIP 时，先解压，再选包含 `manifest.json` 的目录。
3. 首次安装会自动打开「句标设置」。填写 [Supadata](https://dash.supadata.ai/) 和 [DeepSeek](https://platform.deepseek.com/api_keys) 的 API Key，然后保存。以后也可以点 Chrome 工具栏里的句标图标打开设置。
4. 打开或刷新一个带原字幕的 YouTube 视频。点播放器左上角的「双语字幕」就能启用画面字幕。网页右下角的「句标 学习台」可以展开字幕轨与回看列表。

### 用 AI 下载并准备安装

把下面整段复制给能操作你电脑文件的 AI。拿到路径后，在 `chrome://extensions` 开启「开发者模式」，点「加载已解压的扩展程序」，选择 AI 返回的文件夹。

```text
请帮我在这台电脑上准备句标 Chrome 扩展。
下载 https://github.com/Riken0321/cue-margin/archive/refs/heads/main.zip 并完整解压到可以长期保留文件的目录，例如我的「文档」文件夹。
找到解压后的 extension 文件夹，确认 manifest.json 直接位于这个文件夹内。
成功后，最终回复只写 extension 文件夹的绝对路径，一行纯文本。
```

## 功能亮点

### 功能介绍

双语字幕、字幕轨和回看片段都能在同一个 YouTube 播放页查看。

![YouTube 播放页中的双语字幕与句标学习台](screenshots/overview.png)

点「复习提纲」可以把字幕整理为关键概念和自测问题。

![句标复习提纲中的关键概念和自测问题](screenshots/review-outline.png)

在「句标设置」可以换主题、连接字幕和翻译服务，并调整预翻时长。

![句标设置中的主题、API Key 和译文缓冲](screenshots/settings.png)

### 实时标记

按 `N` 记片段，按 `B` 记疑问。保存成功后，画面上方会显示确认提示，回看片段会保留播放位置、字幕和可截取的画面。

![画面上的疑问已保存提示和学习台中的记录](screenshots/live-mark.png)

### 实时双语翻译

点播放器左上角「双语字幕」，原文与译文会跟随播放进度，全屏时也能查看。

![YouTube 全屏播放时的英文原字幕和中文译文](screenshots/bilingual-subtitles.png)

默认优先取英文字幕。YouTube 播放器选中了其他字幕语言时，句标会跟随该选择。画面字幕随播放器控制栏上下移动，控制栏隐藏时靠近画面底边。首次开启会从当前时间往前方准备约 30 秒的译文。播放时，新句子一进入预翻范围，扩展就开始补译。设置页可选择 15 至 90 秒，较高倍速或较慢响应可能让扩展提前补得更多。拖动进度条会优先准备落点附近。译文等待期间会显示原文，已翻译的句子可离线复用。当前支持读取点播视频已有字幕。

翻译前会把连续的残句接起来，简短的多句可以同屏。换人、明显停顿或字幕太长时分开显示。

在「原字幕」里点「添加 Key」，可以保存多把你有权使用的 Supadata API Key。句标先读本地字幕缓存，最多保留 200 条字幕轨。需要读取新字幕时，Supadata 明确返回月额度已用尽才按保存顺序切换。短时限速会等待后用同一把 Key 重试。

## 学习台

- 在学习台右上角或扩展设置页点「主题」，可切换纸白、炭黑、藏青、蜂蜜黄、雾紫、砖红、桃粉。选择会自动保存在当前浏览器，同时应用到句标的画面字幕。
- 在字幕轨里搜索内容，点时间戳可跳到对应位置。可选原文、双语、简体中文，导出 SRT 时使用当前已准备好的译文。
- 学习台打开或焦点在播放器时就能用标记快捷键，也可以直接点「记片段」或「记疑问」。
- 可以单独写笔记、按当前视频查看或查看全部，将 Markdown 与截图一起导出为 ZIP。在疑问笔记中点「识别词汇」，可提交这一张截图提取英文词汇。
- 在「当前视频」或「全部片段」视图点「清空」，确认后会删除该范围内的回看片段。
- 「讲解」使用当前字幕及其附近几句，「复习提纲」使用字幕摘录。

## 数据与服务

Chrome 本地扩展存储保存密钥。字幕、译文和片段放在扩展自己的 IndexedDB 资料库。读取字幕时把视频地址发给 Supadata。翻译和讲解时把相关字幕发给 DeepSeek。只有点「识别词汇」才发送对应的笔记画面。服务请求使用用户自己的账户额度。

服务接口参考 [Supadata Transcript](https://docs.supadata.ai/get-transcript)、[DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) 和 [DeepSeek Vision](https://api-docs.deepseek.com/guides/vision/)。
