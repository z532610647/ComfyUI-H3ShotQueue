# ComfyUI-H3ShotQueue

**H3 分镜队列参考转视频** · v4.17

用镜头清单管理 MiniMax H3 的提示词、参考图片、参考音频和时长，逐镜头完成生成、解码、保存与 MP4 验证，再执行下一镜头。支持共享素材库、图片点击顺序编号、JSON / ZIP 批量导入和生成结果链接。

A ComfyUI custom node that replaces `MiniMaxH3ReferenceToVideo` with a sequential shot queue, shared reference assets, and JSON/ZIP project import. Requires an existing working MiniMax H3 workflow.

## 分镜稿工作台与一镜到底分段队列

[工作台安装与使用](storyboard-workbench/README.md)。下载仓库 ZIP 后，双击工作台目录里的 **打开分镜稿.cmd**。配套的 H3 一镜到底分段节点和示例工作流也在该目录。

## 安装

在 ComfyUI 的 `custom_nodes` 目录执行：

```bash
git clone https://github.com/z532610647/ComfyUI-H3ShotQueue.git
```

也可以从 [Releases](https://github.com/z532610647/ComfyUI-H3ShotQueue/releases) 下载插件 ZIP，解压后确保目录为：

```text
ComfyUI/custom_nodes/ComfyUI-H3ShotQueue/
├── __init__.py
├── nodes.py
└── web/shot_queue.js
```

重启 ComfyUI，在浏览器按 Ctrl+F5 刷新。节点面板应显示 **v4.17**。升级时覆盖已有插件文件夹或在插件目录执行 `git pull`，保留自己的工作流。

### 环境要求

- 已能正常运行 MiniMax H3 的 ComfyUI 环境，包含 `comfy_extras.nodes_minimax_h3.MiniMaxH3ReferenceToVideo`。
- 原有模型、视频 VAE、音频 VAE，以及自己的 `SelfLiftH3Sampler` 等采样节点。
- Python 3.10+，Python 依赖 `aiohttp`、`av`。ComfyUI 通常已经提供这些依赖；若缺失，使用运行 ComfyUI 的 Python 执行 `python -m pip install -r requirements.txt`。
- 浏览器支持普通 DOM 控件。滚轮和控件布局已在模拟画布验证，用户实际的 Nodes 2.0 版本仍需自行确认。

本插件不包含模型。视频生成效果取决于原生 H3、提示词及输入素材。

## 替换现有节点

删除工作流中的 `MiniMaxH3ReferenceToVideo`，添加 **H3 分镜队列参考转视频**（类型：`H3ShotQueueReferenceToVideo`），重新连接：

| 接口 | 类型 / 连接 |
| --- | --- |
| clip | CLIP |
| vae、audio_vae | VAE |
| width、height、length | INT |
| ref_image_size | match / max |
| positive 输出 | SelfLiftH3Sampler 的 positive，以及 ConditioningZeroOut → negative |
| LATENT 输出 | SelfLiftH3Sampler 的 latent_image |
| filename_prefix 输出 | SaveVideo 的 filename_prefix |
| length 输出 | 可连接需要帧数的下游输入，避免连接到本节点的上游形成循环 |

原有采样、调度、解码、CreateVideo 与 SaveVideo 节点继续使用原设置。SaveVideo 必须使用 **MP4**，并将 `filename_prefix` 连接到本节点；队列会验证整条保存流程。

可选参考视频 / 视频音频输入接口保留。参考图片与独立参考音频改在节点内选择。

## 素材选择与镜头编辑

1. 在当前镜头的图片或音频区统一上传，也可以拖入多份文件或从 `input` 已有文件添加。
2. 点击图片即可选择 / 取消。先点击 C，再点击 A，则 C 是 `<Picture 1>`，A 是 `<Picture 2>`，与库内排列或上传顺序无关。取消后重新勾选会排到末尾。音频按勾选顺序编号。
3. 上方已选参考图可以点击直接取消使用。卡片右上角 **×** 从共享库和所有镜头中移除该素材引用，磁盘文件保留。
4. 每镜头最多启用 **7 张图片、3 份音频**。提示词中的 Picture / Audio 标签应对应实际编号，改变素材顺序不会自动改写提示词。
5. 图片区可调宽度、高度与预览大小，支持整体放大；提示词区、素材区和结果列表支持滚动。界面尺寸和素材库随工作流保存。

图片区的“一键清空图片”、音频区的“一键清空音频”分别清空对应共享库及所有镜头引用。“一键清空全部素材”同时清空图片和音频。清空会保留磁盘原文件、镜头名称、提示词与时长；正在运行的任务仍使用启动时快照。上传或导入进行中不能清空，避免操作互相冲突。清空后记得保存工作流，并核对提示词中是否还引用已移除的 Picture / Audio 标签。

“添加镜头”复制当前镜头的提示词、时长、附件与启用状态，随后可以独立修改。“上一镜 / 下一镜”切换编辑位置，“上移 / 下移”改变镜头顺序。所有镜头共用 width / height；每镜头可填写不同秒数，使用 24fps 并按原 H3 帧数公式对齐。

## 运行与结果

- ComfyUI 普通运行和“运行全部镜头”从镜头 1 开始。
- “生成当前镜头”只生成当前镜头；“从镜头 N/总数生成到最后”从选定位置继续。
- 运行使用启动时的镜头快照，后续编辑不会改变已经提交的任务。
- 每次仅提交一个镜头的完整工作流，MP4 验证、当前缓存清理和原生任务历史成功后才提交下一镜头。失败或中断会停止后续镜头。
- 节点的“生成结果”显示最近一次队列成功保存的视频。结果索引存入 `output/h3shotqueue_results`；保存工作流后可以保留运行 ID，重新打开后恢复链接。

最终文件名为 `minimaxyymmddhhmmss-场号-镜头号.mp4`，例如：

```text
minimax261003143025-02-008.mp4
```

优先读取镜头清单的 `scene_number` / `shot_number`，否则从“场景02_镜头008”这样的名称提取。未填场号时使用 `00`，未填镜头号时使用清单顺序（从 `001` 开始）。时间采用 ComfyUI 服务器本地时间。

SaveVideo 原先的 `_00001_` 尾号在保存验证后移除。Windows 文件占用时后台重试清理旧路径，持续占用则保留旧兼容路径；无尾号视频仍作为最终结果。同名结果不会覆盖。该命名规则适用于本插件提交的队列任务。

## 批量导入

节点展开“批量导入镜头”，选择追加或替换，再选择 JSON / ZIP。ZIP 根目录必须有 `shots.json`，可同时包含图片、音频和 UTF-8 提示词 TXT。JSON 中的路径相对 `ComfyUI/input`，ZIP 中的路径相对 ZIP 根目录。

```json
{
  "shots": [
    {
      "name": "场景02_镜头008",
      "scene_number": 2,
      "shot_number": 8,
      "prompt": "使用 <Picture 1> 作为人物参考，填写完整镜头描述。",
      "duration_seconds": 5,
      "images": ["images/character.png"],
      "audios": []
    }
  ]
}
```

同一素材可被多个镜头复用，只需放一份；导入后会按内容摘要存入 `input/h3shotqueue/imported`。导入不会自动生成，检查内容后点击运行。

完整格式与限制见 [IMPORT.md](IMPORT.md)。[JSON 模板](examples/shots.json) 和 [ZIP 模板](examples/H3ShotQueue-import-template.zip) 可直接导入，两镜头均为待填写的文本模板，没有附带图片或音频。

## 常见问题

- **找不到原生 H3 模块**：先确认当前 ComfyUI 已能运行 `MiniMaxH3ReferenceToVideo`。
- **界面仍显示旧版本**：确认没有重复插件目录，重启 ComfyUI 并 Ctrl+F5。
- **队列拒绝启动**：确认本次运行只有一个 H3 队列节点、SaveVideo 连接正确且编码为 MP4、引用素材文件存在。
- **改名或文件占用**：插件只清理已验证视频的旧兼容路径，不会覆盖另一个同名结果；持续占用时旧带尾号路径可能暂时保留。
- **改顺序后人物不对应**：检查提示词的 `<Picture n>` 是否与当前已选编号一致。

## 开发与验证

```bash
python -m pip install -r requirements.txt
python tests/test_contract.py
python tests/test_import.py
node tests/test_frontend.mjs
```

后端测试模拟 ComfyUI / 模型边界，MP4 编码与解码使用真实 PyAV。前端测试模拟节点与 DOM。浏览器交互曾在 Edge 模拟画布验证；此发布没有进行实际 H3 GPU 生成或完整 Nodes 2.0 兼容性验收。

[更新记录](CHANGELOG.md) · [问题反馈](https://github.com/z532610647/ComfyUI-H3ShotQueue/issues)

## 许可证

本插件代码采用 [MIT License](LICENSE)。ComfyUI、MiniMax H3 模型和其他依赖遵循各自许可证。
