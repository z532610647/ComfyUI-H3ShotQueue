# H3 分镜批量导入

节点内展开“批量导入镜头”，选择追加或替换，再选 JSON / ZIP。校验成功后镜头与共享素材自动写入节点。检查素材编号，保存工作流，然后点击“运行全部镜头”。替换仅替换镜头清单，共享库已有素材保留。

## JSON 格式

```json
{
  "assets": {"images": ["images/角色.png"], "audios": ["audio/对白.wav"]},
  "shots": [
    {"name": "开场", "prompt": "使用 <Picture 1> 人物与 <Audio 1> 声音。填写完整镜头描述。", "duration_seconds": 5, "images": ["images/角色.png"], "audios": ["audio/对白.wav"]},
    {"name": "近景", "prompt": "使用 <Picture 1> 人物。填写完整镜头描述。", "duration_seconds": 7, "images": ["images/角色.png"], "audios": []}
  ]
}
```

JSON 中素材路径相对 ComfyUI/input。assets 可省略；各镜头引用的素材自动进入共享库。images 数组顺序决定参考图编号，最多 7 张；audios 最多 3 份。可选 images_enabled 布尔数组用于禁用图片。duration_seconds 可省略，使用节点 length；填写时按原有 24fps 与 H3 帧数对齐公式换算。宽高仍由节点统一输入。

## 含素材的 ZIP

将以下内容直接压入 ZIP，shots.json 必须在根目录，不要多套一层文件夹：

```
shots.json
images/角色.png
audio/对白.wav
prompts/001.txt
```

清单格式同上，但素材路径相对 ZIP 根目录。提示词可直接写 prompt；也可用 "prompt_file": "prompts/001.txt"，TXT 为 UTF-8，二者只能选一个。JSON、TXT 内文本都是项目数据，不会作为命令执行。

同一素材可以在上百个镜头里重复引用，ZIP 内只需放一份。导入按内容摘要存入 input/h3shotqueue/imported，重复导入复用文件，不覆盖原文件。导入后原素材包可以保存在任意位置。

每次 1–10000 镜头；JSON 最多 8MB；ZIP 上传最多 2GB、展开总量最多 4GB、单文件最多 512MB、最多 10000 个条目。仅导入引用的图片/音频与提示词，不运行脚本，不接受越界路径或符号链接。

## 附带模板

H3分镜导入模板.json 与 H3分镜导入模板.zip 可直接导入，两镜头均未附参考素材。先改为自己的提示词；如需参考生成，按上方格式加入图片和音频路径，并将对应文件放入包内。模板不自动触发生成。

## 结果

每镜头 MP4 验证保存成功后显示在“生成结果”，点击镜头文件名链接可在浏览器打开并保存。保存工作流可保留运行 ID，服务器也写结果索引；原采样、解码与 SaveVideo 设置保持不变。

## 文件命名编号
可选字段 `shot_number`、`scene_number` 指定镜头号、场号；优先于 name 中的编号。未填时从如“场景02_镜头008”的名称提取；镜头号缺省为清单顺序，场号缺省为 00。输出前缀为 minimaxyymmddhhmmss-场号-镜头号。
