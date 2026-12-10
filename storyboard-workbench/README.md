# 分镜稿工作台

在 GitHub 仓库点 **Code → Download ZIP**，解压后进入 `storyboard-workbench`。Windows 安装 Node.js 22 或更新版本，双击 **打开分镜稿.cmd**。也可在此目录运行 `node server.cjs`，然后访问 [本机分镜稿工作台](http://127.0.0.1:8773/)。

- 在顶部 **项目名称** 输入框直接改名；点 **更多** 会在项目栏展开操作。
- **镜头画面**从图1开始；拖动卡片到同栏另一张图的位置即可重排。外观和道具参考接续编号。手绘阅读图仅用于核对且不占生成图号。页面图号、导演交接包中的 `images` 和 `image_roles` 同序。
- **配音音色**常驻，**对白参考**与**运镜参考**在同一行按需展开。
- “项目文件”可以导回工作台继续编辑，“导演交接包”用于准备 H3 指令与参考，详见 [交接包协议](pipeline-contract.md)。
- 本机稿件在 `project-cache/`。更新代码前可先导出项目文件备份。项目缓存及私人示例素材均不在发布范围内。

在左侧镜头目录点 **多选**，再直接点击镜头行。选中行会高亮，按住 Shift 点击另一行可连选一段。点 **改场次 / 镜号** 后按目录顺序编号。也可用顶部 **批量编号**，或在镜头卡上点 **从此镜编号**。选择起止镜头，填统一场次，或关闭连续编号只改场次。连续编号可指定起号、补零位数和场次前缀。确认预览后一次应用，支持撤销。编号碰到范围外的镜号时，调整范围或起号后再应用。

## 安装 H3 一镜到底分段队列

1. 把本目录中的 `ComfyUI-H3UnifiedShotQueue` 复制到 ComfyUI 的 `custom_nodes`，重启 ComfyUI。节点可装在已有的 MiniMax H3 工作流里，也可打开随附的 `01_H3_手动输入_SelfLift工作流.json`。
2. 示例工作流需要支持原生 MiniMax H3 的 ComfyUI、[SelfLift](https://github.com/facok/comfyui-SelfLift)、[KJNodes](https://github.com/kijai/ComfyUI-KJNodes) 和 YCNodes-MiniMax-H3 的 H3SigmaRefiner。长镜拼接需要 FFmpeg 或 imageio-ffmpeg。模型名见 `02_示例模型清单.tsv`。按 ComfyUI 缺失节点提示和模型清单安装依赖。
3. 在节点内可手动绑定素材和提示词，也可导入根目录含 `shots.json` 的 H3 导入 ZIP。转换工作台导演交接包时，按 `images` 顺序编排参考并保留每镜的 `duration_seconds` 与 `generation_mode`。
4. 自动模式在超过 10 秒时走分段；普通镜也可以和长镜混排。可先生成当前镜，再运行整个队列。

仓库根目录仍提供原版 ComfyUI-H3ShotQueue 的安装入口。工作台和随附分段节点的后续修改可提交到同一仓库，下载 ZIP 始终跟随默认分支。
