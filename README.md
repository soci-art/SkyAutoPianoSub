# 光遇弹琴 Swiplet 仓库

给 [Swipt](https://swipt.io) 用的自制 Swiplet 仓库，目前包含：

- **光遇弹琴探针**（sky-piano-probe）：验证 Swipt 的触摸注入能否用于《光遇》自动弹琴的探针，含四项测试——三指和弦、120 BPM 八分音符跟拍、长按 1 秒、截图自动找键。正式版（15 键校准 + Sky Studio JSON 谱导入播放）将在探针通过后加入本仓库。

## 在 Swipt 里添加本仓库

1. 打开 Swipt → Swiplet 列表 → 右上角 **+**；
2. Repository 分区 → **Add Repository**；
3. 粘贴本仓库的订阅地址：`https://github.com/soci-art/sky-piano/releases/latest/download/swiplets.json`
4. 在仓库里点「光遇弹琴探针」安装。以后更新也走这里，不用再手动导入文件。

使用探针需要 Swipt 已完成配对、并开着环回 VPN（如 LocalDevVPN）。
