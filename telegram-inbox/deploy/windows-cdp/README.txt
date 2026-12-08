Snapchat CDP 桥（Windows）使用说明
=====================================

作用：这台 Windows 只负责跑一个 Chrome，阿里云上的客服台通过 SSH 隧道
遥控这个 Chrome 收发 Snapchat 消息。阿里云那台机器因此几乎不占内存。

准备（只做一次）
----------------
1. 把这三个文件放到同一个文件夹，例如 C:\snap-cdp\
     snap-cdp.bat
     install-autostart.bat
     snap-cdp.key        <- 私钥
2. 收紧私钥权限（否则 ssh 会报 UNPROTECTED PRIVATE KEY FILE）：
     在 C:\snap-cdp 里按住 Shift 右键 -> 在此处打开 PowerShell，执行：
       icacls snap-cdp.key /inheritance:r /grant:r "%USERNAME%:R"
3. 双击 snap-cdp.bat。

跑起来的样子
------------
- 弹出一个 Chrome 窗口（about:blank，空白页是正常的，登录态由服务器注入）。
- 同一个窗口（黑框）里会一直挂着 ssh 隧道，别关。
- 日志写在同目录 snap-cdp.log。

验证是否成功
------------
浏览器里访问 https://ailis.cc.cd/app ，用管理员登录，看「渠道账号」里
Snapchat 1 是否显示在线；或让对方查服务器日志出现：
  Snapchat 账号（Snapchat 1）：已连接（远端浏览器 CDP）

开机自启
--------
双击 install-autostart.bat，以后登录 Windows 自动启动。
取消：schtasks /delete /tn "SnapchatCDP" /f

注意事项
--------
1. 这台机器不要睡眠/休眠（设置 -> 系统 -> 电源，睡眠设为「从不」）。
   笔记本合盖也要设成「不采取任何操作」。
2. 别把 9222 端口映射到公网，别在安全组/路由器放行它。
   CDP 端口等于这台机器上 Chrome 的完全控制权。
3. 同时只能有一台机器连（服务器上 9222 只绑一个）。
4. 想换出口 IP，在 snap-cdp.bat 里填 PROXY 那一行，重启脚本即可。
5. 机器重启后先双击 snap-cdp.bat（或已设自启），最多 60 秒服务器会自动连上。
