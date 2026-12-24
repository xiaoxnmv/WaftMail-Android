# 自托管新邮件提醒

默认 APK 完全在本地工作。需要 Google 后台推送时，另行构建[启用 FCM 的 Android 客户端](../../docs/android.md)，并在自己控制的主机上运行这个可选服务。它只负责唤起提醒。收信、下载、AI 回复、待办和搜索仍由客户端完成。

## 运行服务

使用 Python 3.11 或更新版本。给服务创建专用的低权限系统用户。以下示例在这个用户的主目录下操作，数据目录必须在仓库之外。密钥和 Firebase 服务端凭据都不能打进 APK。

```sh
python3 -m venv "$HOME/waft-push-env"
. "$HOME/waft-push-env/bin/activate"
python -m pip install -r tools/push/requirements.txt
python tools/push/gateway.py init "$HOME/.waft-push"
```

初始化只接受尚不存在的目录，生成一组独立密钥和配置文件。请安全分发密钥，不要贴到日志、聊天、截图或工单里。可在分发后移除服务器上的两份明文密钥文件，服务只使用配置中的摘要。

| 文件 | 用途 |
| --- | --- |
| `publisher.key` | 只交给配对电脑。允许发送新邮件提醒，无法注册设备。 |
| `device.key` | 只交给一台手机。允许注册、更换及解除这台设备的 FCM 安装 ID。 |
| `config.json` | 每组有独立的发布方和设备密钥摘要。默认没有服务器监测邮箱。 |
| `push.sqlite` | 启动后生成。含安装 ID、设备密钥摘要、事件去重记录、短期重试队列和可选 IMAP 检查点。请限制整个目录的访问权限。 |

在同一个 Firebase 项目启用 Cloud Messaging API，给服务端配置具有发消息权限的应用默认凭据。优先使用运行环境的服务账号。如需使用凭据文件，仅把文件路径放入服务进程的 `GOOGLE_APPLICATION_CREDENTIALS`。部署须遵循 [Firebase Admin 设置说明](https://firebase.google.com/docs/admin/setup)。

```sh
python tools/push/gateway.py serve "$HOME/.waft-push" --port 8765
```

服务只监听 `127.0.0.1`。在同一台主机上配置带受信任证书的 HTTPS 反向代理，只转发下列路径。保留 Authorization 请求头，禁止记录请求体和鉴权头，设置请求频率、请求体大小与连接数限制。客户端填写形如 `https://push.example.com` 的服务根地址，不支持重定向、用户名、查询参数和子路径。

| 接口 | 权限 | 请求体 |
| --- | --- | --- |
| `POST /v1/devices` | 设备密钥 | 仅 `fid`，当前安装的 Firebase Installation ID |
| `DELETE /v1/devices` | 设备密钥 | 空 |
| `POST /v1/events` | 发布密钥 | 仅 `eventId`，随机 UUID v4 |

成功返回 204。网关每组在 20 秒内合并提醒，去重记录保留至下一次清理，保留窗口为 24 小时。每台设备只保留一条待发提醒，5 分钟后放弃重试。FCM 的消息体只含 `kind=new-mail` 与随机事件号，不传邮箱地址、主题、验证码、邮件正文或登录凭据。服务器和 Google 仍可见投递时间、安装标识和连接元数据。用户点开远端通知时，手机按原有同步流程获取邮件。

## 默认由电脑监测

用系统的密钥管理工具给 **Waft 桌面进程** 注入下列环境变量。在启动进程前设置，勿把密钥写入仓库、快捷方式参数或同步设置。使用包含本次改动的 GPUI 或 Tauri 桌面版本。已有的旧客户端不会发布事件。

| 变量 | 值 |
| --- | --- |
| `WAFT_PUSH_URL` | 网关 HTTPS 根地址 |
| `WAFT_PUSH_PUBLISHER` | 该组的 `publisher.key` 内容，去除末尾换行 |
| `WAFT_PUSH_ACCOUNTS` | 本机允许监测的完整邮箱地址，多个用逗号分隔，不能用通配符 |

电脑仅在这些邮箱的正常同步发现新的未读收件箱邮件时发布提醒。首次导入、重复数据与历史回填不触发。桌面本机的通知开关与手机独立。电脑关机、离线、停止同步时不能代为监测。取消以上环境变量并重新启动桌面进程即可停止发布。

手机在“设置 → 通用 → 后台推送”输入网关地址与 `device.key`，点“配对推送服务器”。要看到系统横幅，还需打开“新邮件通知”和 Android 系统通知权限。解除配对会先移除本机保存的密钥，再尝试注销网关设备与 FCM 注册。手机离线、丢失或不再受信任时，请在服务器删除对应设备摘要并重启服务。

## 可选的单邮箱授权

仅在确实信任该服务器并需要电脑离线时也监测的情况下启用。每个邮箱需要单独授权，使用可撤销的 IMAP 应用专用密码，不要使用主密码。客户端不会把本地保存的邮箱密码上传给网关。服务器持有的应用专用密码可能有读取整箱邮件的权限，即使当前服务仅请求元数据。

在该组的 `monitors` 数组中加入下面的条目，在服务器上单独创建密码文件并设置为仅服务用户可读（Unix 权限 600）。完成后重启网关。已交给服务器监测的邮箱建议从电脑的 `WAFT_PUSH_ACCOUNTS` 移除，避免两个来源重复提示。

```json
{
  "enabled": true,
  "host": "imap.example.com",
  "port": 993,
  "user": "sample@example.com",
  "password_file": "/srv/waft-secrets/sample.imap",
  "interval": 120
}
```

使用带证书验证的 IMAPS，默认每 120 秒检查一次，最短 60 秒。仅查询 INBOX 的 UIDVALIDITY、UIDNEXT 和新 UID 范围内的未读、未删除标记，不下载正文或改写已读状态。首轮和 UIDVALIDITY 改变时建立基线，查询失败时保留上次检查点。OAuth、POP3 和专有 API 邮箱仍可通过配对电脑提醒。取消授权时删除此条目、重启服务，在邮箱提供方撤销专用密码并清理密码文件。

## 多设备、轮换与验证

每台设备和每个发布端都要有独立的 32 字节随机密钥（URL 安全的无填充 Base64，长度 43）。可对另一个未使用的目录执行 `init` 生成新密钥。把新目录配置内对应的摘要加入原组的 `devices` 或 `publishers` 数组，重启后分发对应密钥。不同用户必须使用不同组和不同组名。删除旧摘要并重启会移除相应设备及待发队列。分发新的设备密钥前先解绑旧设备。

```sh
python -B -m unittest discover -s tools/push -v
```

测试使用临时目录和虚构 IMAP 服务器。装好依赖后，还会在本机回环地址上启动临时 HTTP 服务，验证配对、重复发布和解绑，并用真实 Admin SDK 编码消息。发送方法由测试替代，不连接 Firebase。
