# Script

个人实用脚本合集。每个工具放在独立目录中，并在目录内提供使用说明。

## 工具

### [transparent-video-converter](./transparent-video-converter/)

Windows 下的纯色背景视频透明化工具。

- 自动从多个时间点的画面边缘识别蓝、绿、白、黑或其他稳定纯色背景。
- 输出带 Alpha 和音频的 ProRes 4444 MOV。
- 输出适合 Windows PowerPoint 尝试使用的透明 GIF 备用文件。
- 生成白底/深灰底边缘预览、Alpha 蒙版和转换验证报告。
- 无 npm 第三方依赖，只需要 Node.js 18+、FFmpeg 和 FFprobe。

> 注意：输出文件包含 Alpha，不代表 Windows PowerPoint 支持透明视频播放。当前 Windows PowerPoint 通常会把 MOV/WebM 的透明区域显示为黑色；透明 GIF 可以播放，但不含音频且画质有限。

详细用法和参数说明见 [工具 README](./transparent-video-converter/README.md)。
