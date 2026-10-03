H3 分镜队列参考转视频，首次 GitHub 发布。

支持逐镜头完整生成与保存、共享图片/音频素材、按点击顺序编号、JSON/ZIP 批量导入、不同镜头时长、结果链接和可调图片预览。

安装：将 ComfyUI-H3ShotQueue-v4.16.zip 解压到 ComfyUI/custom_nodes，重启 ComfyUI 并 Ctrl+F5 刷新。插件调用原生 MiniMax H3，需要已有可正常生成视频的模型和工作流。

最终命名：minimaxyymmddhhmmss-场号-镜头号.mp4。Windows 占用旧文件名时延迟清理，不影响已保存结果。

附带 JSON 和 ZIP 导入模板。模板提示词需自行填写，没有附带参考图片或音频。

验证：后端契约/保存/队列测试、导入测试及前端回归；没有进行实际 GPU 生成或完整 Nodes 2.0 验收。
