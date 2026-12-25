# WaftMail Android 开发与验收

Android 使用已有 React 界面、Tauri 2 命令和 Rust 邮件核心。桌面发行入口仍在 `native/`，GPUI 和 Tauri 共用邮件、数据库和 AI 逻辑。Android 适配集中在 `src-tauri/android/`、`src-tauri/src/android.rs`、移动端能力清单和 `src/styles/mobile.css`。修改时请保持平台条件编译，不要把 Java、FCM 或 Android SDK 引入桌面构建。

## 使用方式

- 手机竖屏一次显示列表或阅读区。从邮件列表内部向右滑动或点左下角菜单打开账户和文件夹，向左滑收起。在“自定义导航 → 侧边栏”调整开关和滑动距离。贴边滑动优先返回上一页，使用系统返回键逐层返回。大屏保留多栏。写信、回复和转发在当前界面内打开，沿用原有编辑器、附件和草稿逻辑。
- 底部 Tab 与侧栏分别保存布局。可调整顺序、名称、图标和可见性，固定账户或文件夹，也可恢复默认值。隐藏入口后仍能从全部操作进入设置。布局和首次引导进度保存在本机 SQLite 的独立设置项中，升级时沿用旧版 WebView 中可读取的配置。
- AI 回复、润色和待办提取使用应用原有的模型配置和授权流程。没有新增外部代理读取邮箱的接口。模型调用可能向所选服务商提交所需的邮件内容，推送网关不参与模型调用。
- 在阅读页的“更多操作”中选择“导出为 PDF / 打印”。Android 使用系统打印界面，可以预览、另存为 PDF 或取消。打印视图复用原有的净化正文并关闭脚本、网络、文件和内容提供方访问。选择实际打印机后，Android 会按所选打印服务的规则处理文档。
- 邮箱密码、授权令牌和模型密钥经 Rust 凭据模块交给 Android Keystore 保护。应用私有目录中的邮件缓存、草稿和索引与下载到公共目录的文件分开。卸载和清除应用数据会移除本地草稿和凭据。升级测试请使用同一签名覆盖安装。

## 构建本地版

准备仓库 `.nvmrc`、`package.json` 与 `rust-toolchain.toml` 指定的工具链，以及 JDK 21、Android SDK 命令行工具、Platform Tools、Android SDK Platform 37.0、Build Tools 37.0.0、NDK 29.0.14206865 和 CMake 3.31.0。配置 `JAVA_HOME`、`ANDROID_HOME` 和 `NDK_HOME`，让 `adb`、`sdkmanager`、`cmake`、`java` 及 `pnpm` 可从终端运行。Windows 需要允许当前用户创建 Tauri 使用的符号链接。Android 最低版本为 API 26，建议用更新的系统 WebView。

从仓库根目录执行以下命令。只在首次生成工程或升级 Tauri 模板后执行 `android init`。生成目录 `src-tauri/gen/android` 被忽略，手工改动不会随代码提交。

```sh
pnpm install --frozen-lockfile
rustup target add aarch64-linux-android x86_64-linux-android
pnpm tauri android init --ci --skip-targets-install
pnpm tauri android build --debug --apk --ci --target aarch64 x86_64
```

构建前置命令自动运行 `node src-tauri/android/prepare.mjs` 和 `pnpm build`。默认产物为 `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`，包含 ARM64 和 x86_64。可以只构建匹配设备的架构。调试包允许调试 WebView，仅用于测试。Android 工作流只保存短期调试制品，不发布桌面版或正式版。

### 登录配置

- Gmail 遵循本仓库 Tauri 登录策略，新建账户使用应用专用密码。Google 新邮件推送与 Gmail 登录是两套独立配置。
- Outlook 的 Microsoft 授权沿用原有 PKCE 登录。按[项目的 Entra 配置](releasing.md)注册公开客户端，构建前设置 `WAFT_OUTLOOK_CLIENT_ID`。没有配置客户端 ID 的包不提供新建 Microsoft 授权登录。不要提供客户端密钥。手动运行 Android 工作流时可读取同名仓库变量。
- 普通 IMAP、POP3 和 SMTP 使用原有提供商预设或自定义服务器设置。安卓使用 rustls，不回退到桌面系统 TLS。真实登录需要分别验证浏览器回跳、授权刷新、收取和投递。

## 后台自动收件

在“设置 → 收件与通知”中开启新邮件通知，允许 Android 发送通知，确保至少有一个已登录的非演示邮箱参与后台收件。也可以在设置首页搜索“持续监听”、“IMAP”或“通知”。

- **持续监听**只有开关，没有倒计时。开启后会常驻一条系统通知，可以在通知栏或设置里关闭。服务因进程被回收而重建、系统重启或覆盖安装后，应用会尝试按已保存的开关恢复监听。关闭新邮件通知或后台自动收件也会关闭此开关。
- **收件速度**按邮箱显示。密码或授权码登录的 IMAP 邮箱，在服务器确认 IDLE 后显示“来信即查”。其他邮箱在正常联网且应用运行时约每分钟检查一次，失败后会退避。Gmail 和 Outlook 的 API 登录、POP3 不走 IMAP IDLE。冷启动的监听服务只订阅 IMAP 来信事件，不运行定时下载循环。来信会触发本地提醒并请求一次独立同步，打开客户端后由常规邮件进程接管。
- 持续监听使用用户可见的 [Android specialUse 前台服务](https://developer.android.com/develop/background-work/services/fgs/service-types#special-use)，不需要 Firebase。提交 Google Play 时需要说明自有 IMAP 服务器的推送订阅用途并通过审核。网络断开、[系统深度休眠](https://developer.android.com/training/monitoring-device-state/doze-standby)、厂商后台限制、强行停止都可能中断监听。需要跨设备提醒时可选下文的自托管推送。
- **定时补查**独立于来信监听。可选择 15、30、60 或 120 分钟的常规检查间隔，默认 15 分钟。可限制仅使用 Wi-Fi、分别停用特定邮箱的后台检查，也可关闭进程存活期间的普通监听。前台手动刷新仍可用。回到前台或恢复联网时会补查邮件。

Android JobScheduler 持久化周期任务。系统可以在应用进程被回收后启动 MailSyncJob，不打开窗口。它复用 Rust 同步、账号锁、网络设置、凭据和本地数据库。任务排除演示邮箱和需要重新登录的邮箱。定时任务与新邮件通知分别控制。系统可能因网络、待机和电量限制延后执行，手动强行停止后请重新打开应用。启用 FCM 并配对后，后台提示还会请求一次同步。

“立即检查”提交一次系统任务，最近检查时间和结果对应系统调度的任务。需要时可从“电池优化设置”检查系统限制。测试通知前请启用应用内及系统通知。后台任务不会启动写信窗口。

## 新邮件通知

默认构建不依赖 Firebase。打开应用内的新邮件通知，并在 Android 系统中允许通知。同步发现新邮件后可以显示本地提醒。Android 限制后台运行，系统冻结或停止应用后，本地同步无法保证实时提醒。

需要后台推送时，在 Firebase 注册 Android 应用 `app.waftmail.android`，将该客户端的 `google-services.json` 放到仓库外。只为这次构建设置 `WAFT_FIREBASE_CONFIG` 为文件的绝对路径。**不要使用服务账号 JSON**。再次构建本地版前取消此变量。以下是 PowerShell 示例。

```powershell
$env:WAFT_FIREBASE_CONFIG = 'C:\private\waft\google-services.json'
try {
  pnpm tauri android build --debug --apk --ci --target aarch64 x86_64
} finally {
  Remove-Item Env:WAFT_FIREBASE_CONFIG -ErrorAction SilentlyContinue
  node src-tauri/android/prepare.mjs
}
```

含 FCM 的 APK 仍需用户主动配对。按[自托管推送说明](../tools/push/README.md)设置同一 Firebase 项目的网关。电脑持发布密钥，只监测明确选中的邮箱。手机在设置中使用独立的设备密钥和 HTTPS 网关地址配对。默认不在服务器存放邮箱密码。电脑离线仍需要提醒时，可逐个邮箱授权服务器通过 IMAPS 查收件箱元数据，撤销时同时删除监测配置并在提供商处撤销专用密码。不要让两端重复监测同一邮箱。FCM 提醒不携带主题、正文、验证码或邮箱地址，Google 和网关仍能看到安装标识、时间等元数据。无法连接 Google 服务的设备仍可使用本地版。

## 在隔离的 Android 模拟器中验收

在独立的英语 Android 15 模拟器上使用演示邮箱。测试镜像选 API 35 Google APIs x86_64，名称以 `WaftMail_Test_` 开头。保持竖屏，使用默认导航。不要登录真实邮箱或模型账户。以下 PowerShell 示例使用已启动的 `WaftMail_Test_35`，端口为 5574。所有脚本都会检查模拟器和调试包，只允许原始演示邮箱。若是新设备，打开应用后可以让第一条测试自动走完引导。

先构建上文的双架构调试 APK，再编译独立的测试 APK。两者使用同一调试签名，测试 APK 不参与用户安装。

```powershell
Push-Location src-tauri/gen/android
try {
  .\gradlew.bat :app:assembleUniversalDebugAndroidTest -x :app:rustBuildUniversalDebug --no-configuration-cache
} finally {
  Pop-Location
}
$env:WAFT_TEST_SERIAL = 'emulator-5574'
$serial = $env:WAFT_TEST_SERIAL
if ((adb -s $serial emu avd name | Select-Object -First 1).Trim() -ne 'WaftMail_Test_35') { throw 'Unexpected emulator' }
$out = 'src-tauri/gen/android/app/build/outputs/apk'
adb -s $serial install -r "$out/universal/debug/app-universal-debug.apk"
adb -s $serial install -r -t "$out/androidTest/universal/debug/app-universal-debug-androidTest.apk"
node tests/android/smoke.mjs
node tests/android/replies.mjs
node tests/android/layout.mjs
node tests/android/print.mjs
node tests/android/ai.mjs
```

- `smoke.mjs` 操作已安装应用的调试 WebView，检查首次启动、系统返回、设置、两组导航的保存与重启、引用回复、附件字节和草稿恢复。它会写入一个虚构的下载文件并舍弃自己创建的回复草稿。
- `replies.mjs` 检查全部回复的发件账户、收件人和抄送，重启应用后再核对原有草稿和引用。转发时检查原附件缺失提示，验证随后转发其他邮件不会带入原收件人。仅使用演示邮件，不发送。
- `layout.mjs` 在测试模拟器上临时调整屏幕尺寸，检查跨行拖动、三栏布局、旋转后的会话、横屏键盘和返回行为。启用屏幕软键盘，关闭自动旋转，测试完成后自动还原尺寸。
- `print.mjs` 在系统打印服务可用的模拟器上打开两次打印预览，分别取消并确认回到原会话。测试不提交打印任务。
- `ai.mjs` 通过 `adb reverse` 接到只监听本机的临时服务，使用内置 AI 命令验证流式回复、润色和待办。要求 AI 未启用、没有已保存的模型密钥且关闭自动提取。完成后移除测试密钥并恢复原模型配置。
- 先运行 `node tests/android/background.mjs`。脚本只在专用模拟器的演示账号上运行，检查已调度的任务，将应用退到后台并回收进程，触发系统任务，核对未打开窗口且完成一次检查。它不测试真实邮箱。
- 打开应用的“新邮件通知”，在模拟器中允许系统通知。运行 `node tests/android/instant.mjs`，验证持续监听开关、前台服务、切入后台和停止后保留定时任务。仅在专用测试模拟器上设置 `WAFT_TEST_REBOOT=1` 时，测试才会重启该模拟器并核对开机恢复。演示邮箱不连接实际邮件服务器。
- 运行 `node tests/android/notifications.mjs`。测试检查密钥读写、文件访问边界、通知关闭、重试去重和一次性点击目标，最后在系统通知栏点开合成提醒，确认进入对应的演示会话。此测试不连接 Google 服务。真实 FCM 端到端投递需要独立的测试项目和设备。

## 合并前检查

使用隔离环境和演示邮箱，不要把实际用户数据、密钥或调试签名放进仓库。先运行以下检查，然后在目标系统验证真实交互。网关测试环境的依赖见上方自托管说明。

```sh
pnpm build
pnpm test:unit
pnpm test:i18n
node --test --test-concurrency=1 "tests/browser/*.test.mjs"
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path native/Cargo.toml -p waftmail-core --lib
# Linux or an isolated hosted runner with the project's loopback TLS setup
cargo test --locked --manifest-path native/Cargo.toml -p waftmail-core --tests
python -B -m unittest discover -s tools/push -v
```

| 范围 | 验收内容 |
| --- | --- |
| Android 包 | 用 `apksigner verify` 检查签名、`aapt dump badging` 检查入口和架构。核对本地构建中无 FCM 服务。 |
| 安装和升级 | 指定测试设备执行 `adb -s SERIAL install -r APK_PATH`，再执行 `adb -s SERIAL shell am start -W -n app.waftmail.android/.MainActivity`。冷启动、强制停止后重开及覆盖升级均应正常。 |
| 交互 | 小屏和大屏分别核对引导、列表、阅读、侧栏、导航定制、键盘、旋转、返回、写信与草稿。对照[桌面验收](testing.md)检查回归。 |
| 数据 | 用合成密钥测试写入、重启读取和移除。测试收发异常、离线重试、附件导入和下载。未获得授权时不使用真实邮箱发信。 |
| 通知 | 覆盖拒绝权限、关闭开关、前台抑制、后台提醒、重复事件及点按跳转。启用 FCM 后另用受控项目验证注册、投递、离线重试和解绑。 |

Windows 本地运行原生核心测试时，邮件 TLS 使用 Windows 系统证书存储。涉及临时根证书的模拟 IMAP、POP3、SMTP 场景请在隔离的 Linux 环境或项目 CI 中验收。不要在日常开发机上安装测试根证书。

Android 使用移动端安全存储、系统文件选择和单窗口导航。系统托盘、桌面快捷键和桌面自动更新保留在桌面端。仅支持旧式 TLS 的邮件服务器可能无法连接。iOS 需要单独接入系统凭据存储、文件和通知并在 Apple 工具链验收。交叉编译、模拟器通过和真机通过应分别记录。
