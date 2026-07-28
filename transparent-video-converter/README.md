# 纯色背景视频一键转透明素材

这个工具把蓝、绿、白、黑或其他稳定纯色背景的视频抠成透明素材。它复用了旧桌宠工具的“从画面边缘自动取背景色”思路，但主转换交给 FFmpeg 的多线程软边缘色键，避免逐帧 JavaScript 洪泛处理在 1080p/4K 视频上慢得不可用。

## 先看清兼容性

- `MOV` 只是容器，不等于带透明通道。本工具的 MOV 使用 **Apple ProRes 4444**，确实包含 Alpha，也保留音频。
- 普通 `libx265`、NVENC HEVC 并不能因此生成 Apple 的 **HEVC with Alpha**。本工具不会输出一个只有文件名像 HEVC Alpha、实际没有透明通道的假文件。
- **Windows PowerPoint 对带 Alpha 的 MOV/WebM 没有可靠的原生播放保证**。即使文件在剪辑软件里透明，放映时也可能变黑。
- Windows PowerPoint 最稳妥的透明动画备用是 GIF，但 GIF **没有音频、最多 256 色、只有二值透明**。有对白时需要把音频单独插入 PPT 并同时自动播放。
- 如果演示必须在 Windows 上稳定、有音频且边缘质量高，更稳妥的方案是预先把数字人合成到最终幻灯片画面，再插入普通 H.264 MP4；这会失去后续在 PPT 内自由换背景的能力。

## 一键使用

现在有两种启动方法：

1. 双击 `双击或拖入视频.cmd`，在弹出的窗口中选择视频。
2. 把视频文件直接拖到 `双击或拖入视频.cmd` 上。

英文文件名的 `convert-transparent-video.cmd` 功能相同。

```text
双击或拖入视频.cmd
```

启动后会立即显示命令窗口；转换成功会自动打开结果目录并弹出完成提示；转换失败会弹窗，并在输出目录保留 `conversion.log` 和 `ffmpeg-details.log`，不再无提示退出。

脚本默认在源视频旁创建：

```text
<原文件名>-transparent/
  <原文件名>_edge-preview-white-dark.png
  <原文件名>_matte-preview.png
  <原文件名>_alpha-prores4444.mov
  <原文件名>_ppt-transparent.gif
  <原文件名>_conversion-report.json
```

先检查两张预览图。`edge-preview-white-dark.png` 会把同一帧分别合成到白底和深灰底上，用来检查色边、黑边和发丝；`matte-preview.png` 中白色应是保留主体，黑色应是删除背景，灰色是半透明边缘。

## 命令行用法

```powershell
node .\convert.mjs "D:\素材\数字人.mp4"
```

自动识别背景色并同时输出 MOV、GIF 和 WebM：

```powershell
node .\convert.mjs --input "D:\素材\数字人.mp4" --color auto --formats mov,gif,webm
```

手动指定背景色：

```powershell
node .\convert.mjs --input "D:\素材\数字人.mp4" --color "#1E4FD8"
```

调整抠像：

```powershell
node .\convert.mjs --input "D:\素材\数字人.mp4" --similarity 0.10 --blend 0.04 --despill blue
```

参数判断：

- 人物被抠穿：降低 `--similarity`。
- 边缘仍有背景色：略微提高 `--similarity` 或 `--blend`。
- 发丝边缘太硬：提高 `--blend`，但过高会让轮廓发虚。
- 蓝/绿边明显：保留默认 `--despill auto`，或明确指定 `blue` / `green`。
- 主体衣服、道具与背景同色：色键方法本身就无法可靠区分，应该更换源视频背景色；继续提高阈值只会让主体破洞。

## 环境

- Windows 10/11
- Node.js 18+
- FFmpeg 与 FFprobe 在 PATH 中

本工具没有 npm 第三方依赖，不需要联网安装包。

转换完成前，脚本会再次解码成品并验证：MOV 必须是带 Alpha 的 ProRes、WebM 必须带 `alpha_mode=1`、源视频有声音时 MOV/WebM 不能丢音频，MOV/GIF 的首帧必须同时包含透明与不透明像素。验证不通过会直接报错，不会把普通无 Alpha 视频冒充成品。

## 测试

```powershell
node .\test.mjs
```
