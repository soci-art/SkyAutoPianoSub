# SkyAutoPiano（光遇弹琴）Swiplet 仓库

给 [Swipt](https://swipt.io) 用的自制 Swiplet 仓库，目前包含：

- **SkyAutoPiano**（sky-piano，原名光遇弹琴）：《光遇》15 键自动弹琴插件。截图自动识别琴键位置；内置 1623 首曲库可搜可点，自备曲谱可用剪贴板或本地文件导入（Sky Studio JSON）；点歌进播放列表后由常驻服务自动弹奏，支持变速，播放列表可左划删除、长按拖动排序；游戏内用辅助功能小圆点控制暂停/继续、下一首、停止。

## 在 Swipt 里添加本仓库

1. 打开 Swipt → Swiplet 列表 → 右上角 **+**；
2. Repository 分区 → **Add Repository**；
3. 粘贴本仓库的订阅地址（三选一，内容完全相同）：
   - GitHub 直连：`https://github.com/soci-art/SkyAutoPiano/releases/latest/download/swiplets.json`
   - 国内直连①：`https://gh-proxy.com/https://github.com/soci-art/SkyAutoPiano/releases/latest/download/swiplets.json`
   - 国内直连②：`https://ghfast.top/https://github.com/soci-art/SkyAutoPiano/releases/latest/download/swiplets.json`

   国内直连是套在 GitHub 原地址前面的公共加速镜像：Swipt 拉订阅时订阅文件已经给出插件包的校验值，它会核对下载到的包与校验值是否一致，不一致就拒绝安装，所以经镜像下载不会装到被调包的文件。哪个能打开就用哪个，已经用 GitHub 直连添加成功的，不用换。
4. 在仓库里点「SkyAutoPiano」安装。以后更新也走这里，不用再手动导入文件。

使用需要 Swipt 已完成配对、并开着环回 VPN（如 LocalDevVPN）。装好后打开插件，第一次先照「使用教程」做一次按键识别校准，再选歌播放。
