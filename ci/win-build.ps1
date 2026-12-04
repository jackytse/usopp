# usopp Windows 发布构建：NSIS setup.exe + .sig + 便携 zip 兜底。
#
# 参考 zoro 的 ci/win-build.ps1，差异点：
#   - release 编译缓存目录必须放在 Windows 系统目录之外（zoro 为 USERPROFILE 下的
#     zoro-target）；SYSTEM 身份的 runner 上 USERPROFILE/TEMP 都在 C:\Windows 内，
#     32 位 NSIS/WiX 会被 WOW64 重定向坑到，详见下方 CARGO_TARGET_DIR 段落；
#   - 附件名 usopp-<ver>-windows-amd64-setup.exe / usopp-<ver>-windows-amd64.zip；
#     便携 README 里的配置路径 identifier 改为 cool.usopp.desktop；
#   - ⚠️ 所有 tauri build 必须走 `pnpm tauri build`（scripts/tauri.js 包装器），
#     不用 zoro 的 `pnpm exec tauri build`——npm script 会自动解析到包装器；
#     包装器在 build 时设置 CI=true、前置 /usr/bin、清理 BASH_ENV/ENV，
#     是本应用在本机无 GUI / 受限 shell 下验证过的唯一可靠入口。
#
# 运行环境：CNB 自建 Windows 节点（宿主机 PowerShell 直跑，无 docker）。
#
# 产物策略（按优先级，任何一项失败都不阻塞其余产物）：
#   1. nsis setup.exe（Windows 通用安装包）——节点上管家类安全软件会拦截
#      未签名工具（makensis 被静默破坏：首次 0xC0000135 加载失败、重下后
#      文件被截断成 2560 字节），经常失败；自修复重试兜底；
#   2. 便携 zip（release 目录下的主程序 + 说明文件）——零工具链依赖，
#      只要 Rust 编译成功就必有，作为兜底交付物；
#   3. msi 不在本节点打包：WiX candle.exe 会被杀软拦截挂死（zoro 实测
#      两次尝试挂死 4.5 + 9.7 分钟，全流程被拖到 ~18 分钟），此处不重复。
#
# 校验项：
#   - tag_push 场景 tag 名 == tauri.conf.json version；
#   - 最终至少产出一件附件，否则失败；
#   - tag 构建时建 release 并上传附件（复用 ci/upload-release.sh，走 git bash）。
#
# ⚠️ 更新签名私钥由 imports 注入（TAURI_SIGNING_PRIVATE_KEY），必须与
#    src-tauri/tauri.conf.json 的 pubkey 是同一对，否则客户端校验失败。
#
# 注意：self-hosted Windows runner 默认 shell 是 Windows PowerShell 5.x，
# 本文件必须带 UTF-8 BOM 才能正确解析中文注释（PS5 无 BOM 按 ANSI 读取）。
$ErrorActionPreference = "Stop"

# rustup 装在 USERPROFILE\.cargo\bin，可能不在 runner 默认 PATH 里，显式补上；
# node 是 setup 阶段便携 zip 装的（USERPROFILE\.cache\nodejs\node-v*-win-x64）——
# stage 之间是新进程，setup 写入的用户 PATH 在本进程不生效，也要在这里补齐，
# 否则调用 node/pnpm 会报 CommandNotFoundException
$NodeHome = Join-Path $env:USERPROFILE ".cache\nodejs"
$NodeDir = Get-ChildItem $NodeHome -Directory -Filter "node-v*-win-x64" -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
$ExtraPaths = @("$env:USERPROFILE\.cargo\bin") + @($NodeDir.FullName)
$env:PATH = (($ExtraPaths | Where-Object { $_ }) -join ";") + ";$env:PATH"
# 用户级持久 PATH（注册表）也要合并：stage 之间是新进程，但它们是 runner
# 主进程的子进程，只继承主进程启动时的环境快照——setup 阶段通过注册表写入
# 的用户 PATH（如 pnpm 所在的 npm 全局 prefix）不会出现在本进程环境里，
# 只能在这里显式读出来追加。追加到末尾，避免覆盖前面显式补齐的优先目录
$UserPath = [Environment]::GetEnvironmentVariable("PATH", "User")
if ($UserPath) { $env:PATH = "$env:PATH;$UserPath" }
Write-Host "node: $(node -v)"

# 与 Mac 节点同理：把 release 编译产物放在固定目录，跨构建复用；cargo 按指纹
# 增量编译，commit 变化只会重编变动的 crate。
# ⚠️ 但该目录绝不能落在 Windows 系统目录内：本 runner 以 SYSTEM 身份运行，
#    USERPROFILE = C:\Windows\system32\config\systemprofile，TEMP = C:\Windows\TEMP。
#    NSIS/WiX 是 32 位程序，WOW64 文件系统重定向会让它们找不到系统目录里
#    target\release\.tauri 下的打包工具，tauri 直接报 "the bundler tools directory
#    is inside the Windows system directory"。因此按优先级挑一个可写、且不在
#    %WINDIR% 下的目录：固定持久缓存 → CI workspace → 脚本所在仓库根。
function Test-InWindowsDir {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $true }
    try {
        $Full = [System.IO.Path]::GetFullPath($Path)
        $WinDirRaw = if ($env:WINDIR) { $env:WINDIR } else { "C:\Windows" }
        $Win = [System.IO.Path]::GetFullPath($WinDirRaw)
        return $Full.StartsWith($Win + [System.IO.Path]::DirectorySeparatorChar,
                                [System.StringComparison]::OrdinalIgnoreCase)
    } catch { return $true }
}

$CandidateTargets = @("C:\ci-cache\usopp-target")
if ($env:CNB_WORKSPACE) { $CandidateTargets += (Join-Path $env:CNB_WORKSPACE ".cache\usopp-target") }
$CandidateTargets += (Join-Path (Split-Path -Parent $PSScriptRoot) ".cache\usopp-target")

$TargetRoot = $null
foreach ($candidate in $CandidateTargets) {
    if (Test-InWindowsDir $candidate) {
        Write-Host "跳过系统目录内的 target 候选: $candidate" -ForegroundColor Yellow
        continue
    }
    try {
        New-Item -ItemType Directory -Path $candidate -Force -ErrorAction Stop | Out-Null
        $TargetRoot = $candidate
        break
    } catch {
        Write-Host "target 候选不可写: $candidate，尝试下一个" -ForegroundColor Yellow
    }
}
if (-not $TargetRoot) {
    Write-Host "== FAIL: 找不到可写的非系统目录作为 CARGO_TARGET_DIR（NSIS/WiX 无法在系统目录内打包）" -ForegroundColor Red
    exit 1
}
$env:CARGO_TARGET_DIR = $TargetRoot
Write-Host "CARGO_TARGET_DIR: $TargetRoot"

# ---------- 1. 版本一致性 ----------
$Version = node -p "require('./src-tauri/tauri.conf.json').version"
# tag_push 事件下 CNB_BRANCH 即 tag 名；手动触发时是分支名
$Ref = if ($env:CNB_BRANCH) { $env:CNB_BRANCH } else { "unknown" }
Write-Host "构建引用: $Ref / 应用版本: $Version / 架构: $env:PROCESSOR_ARCHITECTURE"

# updater-manifest 是热更新清单承载 tag（见 upload-release.sh finalize），
# 不是版本 tag——CI 维护清单时若触发了 tag_push 流水线，直接跳过构建
if ($Ref -eq "updater-manifest") {
    Write-Host "updater-manifest 为热更新清单 tag，跳过应用构建"
    exit 0
}

if ($Ref -like "v*") {
    if ("v$Version" -ne $Ref) {
        Write-Host "tag 与版本号不一致：tag=$Ref，tauri.conf.json version=$Version。" -ForegroundColor Red
        Write-Host "请同步修改 src-tauri/tauri.conf.json 与 package.json 的 version 后重新打 tag。" -ForegroundColor Red
        exit 1
    }
    Write-Host "OK: tag 与应用版本一致"
}

# ---------- 2. 编译（release） ----------
# 先只做编译，不指定 bundle 类型——产物在 $TargetRoot\release\usopp.exe。
# 安装包随后按需分次打包：每一类失败都不影响编译成果的交付。
# 先清掉 bundle 输出目录：编译缓存卷里会残留旧版本的安装包，
# 不清理的话后面的产物收集可能挑中上一次的旧包。
$BundleDir = Join-Path $TargetRoot "release\bundle"
if (Test-Path $BundleDir) { Remove-Item -Recurse -Force $BundleDir }
$StartAt = [DateTime]::Now
# 走 scripts/tauri.js 包装器（npm script 自动解析）
pnpm tauri build --no-bundle
if ($LASTEXITCODE -ne 0) {
    Write-Host "== FAIL: Rust release 编译失败（tauri 退出码 $LASTEXITCODE）" -ForegroundColor Red
    exit 1
}
Write-Host ("编译耗时: {0}s" -f ([int]([DateTime]::Now - $StartAt).TotalSeconds))

# ---------- 3. 安装包打包（尽力而为） ----------
# 应用内自动更新：TAURI_SIGNING_PRIVATE_KEY（CNB 密钥仓库 usopp.yaml 注入）存在时，
# 给 nsis 打包追加 --config 覆盖开启 createUpdaterArtifacts——tauri 会在
# setup.exe 旁产出 .sig 签名（Windows 更新链路用的就是 setup.exe）。
# 覆盖配置必须写成临时 JSON 文件再传 --config <路径>，原因有二：
#   1. tauri CLI 的 --bundles 是变长参数，命令尾部追加裸 JSON 会被它当作
#      bundle 名吞掉（invalid value ... for '--bundles'）；
#   2. PS 5.1 向原生命令传含双引号的参数有引号转义坑，JSON 内嵌引号会被
#      拼坏；文件路径无空格无引号，天然安全。
# 注意：--config 与路径必须作为两个独立参数传（不能用
# $BuildConfigPath = "--config xxx" 拼接——PS 5.1 会把含空格的字符串变量当作
# 单个参数加引号传给原生命令，tauri 收到 flag 与值粘连的参数直接报错）。
#
# useLocalToolsDir=true：把 NSIS/WiX 工具缓存固定到 target\.tauri。默认缓存目录
# （SYSTEM 用户下为 C:\Windows\system32\config\systemprofile\AppData\Local）在
# 系统目录内，32 位打包工具在 WOW64 重定向下找不到自己的文件；target 已移到
# 非系统目录，工具随之落到可访问位置。普通 nsis、updater nsis 及失败重试
# 三条命令统一走这份配置。
$BuildConfigPath = ".tauri-updater-config.json"
if ($env:TAURI_SIGNING_PRIVATE_KEY) {
    Set-Content -Path $BuildConfigPath -Value '{"bundle":{"createUpdaterArtifacts":true,"useLocalToolsDir":true}}' -Encoding ascii
    Write-Host "检测到签名密钥，开启应用内更新产物"
} else {
    Set-Content -Path $BuildConfigPath -Value '{"bundle":{"useLocalToolsDir":true}}' -Encoding ascii
    Write-Host "未配置 TAURI_SIGNING_PRIVATE_KEY，跳过更新包签名（应用内更新将无 Windows 条目）"
}

$HasNsis = $false
$HasMsi = $false

<#
.SYNOPSIS
    修复被安全软件"疫苗化"的打包工具目录，返回是否值得重试。
.DESCRIPTION
    节点上的杀软会把未签名的 makensis.exe / candle.exe 截断或拦截（典型表现：
    文件只剩几 KB、启动报 0xC0000135 STATUS_DLL_NOT_FOUND）。两种修复手段：
    1. 主程序被截断 → 删除整个工具目录，tauri 下次构建会重新下载干净副本；
    2. 文件完整但启动被拦 → 大概率是 MOTW（Zone.Identifier 下载标记），
       递归解除后重试。
#>
function Repair-ToolDir {
    param([string]$ToolDir, [string]$MainExe, [int]$MinSize)
    $Exe = Join-Path $ToolDir $MainExe
    if (-not (Test-Path $Exe)) { return $false }
    if ((Get-Item $Exe).Length -lt $MinSize) {
        Write-Host "检测到 $MainExe 被截断（疫苗化），删除 $ToolDir 强制重新下载..." -ForegroundColor Yellow
        Remove-Item -Recurse -Force $ToolDir -ErrorAction SilentlyContinue
        return $true
    }
    # NSIS 的运行时资源在独立目录（tauri\share\nsis\Stubs 等）：stub 文件无
    # 扩展名，是杀软的重点误删对象（zoro v0.1.9 实测 makensis.exe 完整但 Stubs
    # 目录整个被删，报 reading stub zlib-amd64-unicode）。目录缺失时把
    # NSIS 本体与 share 一起删掉，tauri 会重新下载完整副本。
    # 工具根目录随 useLocalToolsDir 变化（target\.tauri 或 %LOCALAPPDATA%\tauri），
    # 从 ToolDir 的父目录推导，避免新布局下检查到旧位置而漏修复。
    $ToolsRoot = Split-Path -Parent $ToolDir
    $StubsDir = Join-Path $ToolsRoot "share\nsis\Stubs"
    if ($MainExe -eq "makensis.exe" -and -not (Test-Path (Join-Path $StubsDir "*"))) {
        Write-Host "检测到 NSIS Stubs 目录缺失（杀软误删），删除工具目录强制重新下载..." -ForegroundColor Yellow
        Remove-Item -Recurse -Force $ToolDir -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force (Join-Path $ToolsRoot "share\nsis") -ErrorAction SilentlyContinue
        return $true
    }
    Write-Host "解除 $ToolDir 的 MOTW 标记后重试..." -ForegroundColor Yellow
    Get-ChildItem $ToolDir -Recurse -File -ErrorAction SilentlyContinue |
        Unblock-File -ErrorAction SilentlyContinue
    return $true
}

pnpm tauri build --bundles nsis --config $BuildConfigPath
if ($LASTEXITCODE -eq 0) {
    $HasNsis = $true
} else {
    # tauri 只报一句 "Failed to bundle app with makensis"，真实报错被吞掉。
    # 打三行诊断进 CI 日志：工具目录内容（看 makensis 是否被杀软截断/疫苗化）、
    # MOTW 标记、直接调用 makensis 的退出码。工具目录必须在这里（打包之后）
    # 探测：useLocalToolsDir=true 时落在 target\.tauri 或 target\release\.tauri
    # （tauri-bundler 版本间路径略有差异），旧的 %LOCALAPPDATA%\tauri 也一并兼容。
    $NsisToolDir = @(
        (Join-Path $TargetRoot "release\.tauri\NSIS"),
        (Join-Path $TargetRoot ".tauri\NSIS"),
        (Join-Path $env:LOCALAPPDATA "tauri\NSIS")
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $NsisToolDir) { $NsisToolDir = Join-Path $TargetRoot "release\.tauri\NSIS" }
    Write-Host "WARN: nsis 打包失败，诊断信息：" -ForegroundColor Yellow
    if (Test-Path $NsisToolDir) {
        Get-ChildItem $NsisToolDir -File -ErrorAction SilentlyContinue |
            ForEach-Object { Write-Host ("  {0}  {1} bytes" -f $_.Name, $_.Length) }
        $Makensis = Join-Path $NsisToolDir "makensis.exe"
        if (Test-Path $Makensis) {
            # 注意：脚本头部 ErrorActionPreference=Stop 时，PS 5.1 会把管道里
            # 的原生 stderr 记录（2>&1）当终止错误，直接杀死脚本（zoro v0.1.9 实测
            # 死在诊断行，msi/zip 兜底全没跑）。这里临时降到 Continue 执行。
            $EapBak = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            & $Makensis -VERSION 2>&1 | ForEach-Object { Write-Host "  $_" } | Out-Null
            Write-Host ("  直接调用 makensis -VERSION 退出码: {0}（-1073741515 = 0xC0000135 加载被拦）" -f $LASTEXITCODE)
            $ErrorActionPreference = $EapBak
        }
    } else {
        Write-Host "  NSIS 工具目录不存在: $NsisToolDir"
    }
    # 自修复重试：截断 → 删目录让 tauri 重新下载；MOTW → 解除标记
    if (Repair-ToolDir -ToolDir $NsisToolDir -MainExe "makensis.exe" -MinSize 100KB) {
        pnpm tauri build --bundles nsis --config $BuildConfigPath
        if ($LASTEXITCODE -eq 0) { $HasNsis = $true }
    }
    if (-not $HasNsis) {
        Write-Host "WARN: 跳过 nsis 安装包。若需恢复安装包产物，请在构建机安全软件中" -ForegroundColor Yellow
        Write-Host "      把 $TargetRoot\.tauri 目录加入信任/白名单。" -ForegroundColor Yellow
    }
}

# msi 已移除：WiX candle 在本节点必被杀软拦截且挂死 5~10 分钟（zoro v0.1.10
# 实测拖慢整条流水线 ~14 分钟仍无产物），此处只保留变量供末尾摘要使用。

# ---------- 4. 收集产物（zip 兜底，保证至少一件） ----------
$Assets = @()          # 相对 AssetDir 的附件文件名（不含 sha256，指纹另行生成）
$AssetDir = "release-assets"
if (Test-Path $AssetDir) { Remove-Item -Recurse -Force $AssetDir }
New-Item -ItemType Directory -Path $AssetDir | Out-Null

if ($HasNsis) {
    $Nsis = Get-ChildItem -Path (Join-Path $BundleDir "nsis") -Filter "*.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($Nsis) {
        $Name = "usopp-${Version}-windows-amd64-setup.exe"
        Copy-Item $Nsis.FullName (Join-Path $AssetDir $Name)
        $Assets += $Name
        Write-Host ("产物: {0} ({1:N1} MB)" -f $Nsis.FullName, ($Nsis.Length / 1MB))
        # 更新包签名（Windows 应用内更新链路用它校验 setup.exe），随附件一并上传
        $NsisSig = "$($Nsis.FullName).sig"
        if (Test-Path $NsisSig) {
            Copy-Item $NsisSig (Join-Path $AssetDir "$Name.sig")
            Write-Host "产物: $Name.sig（应用内更新签名）"
        } else {
            Write-Host "WARN: 未找到 setup.exe.sig，应用内更新将无 Windows 条目" -ForegroundColor Yellow
        }
    }
}

# 便携 zip 兜底：主程序 exe + WebView2 说明。Tauri 前端资源内嵌在 exe 中，
# Win10/11 20H2+ 系统自带 WebView2 运行时，解压即可运行，无需安装。
if ($Assets.Count -eq 0) {
    Write-Host "安装包均未产出，走便携 zip 兜底..."
    $MainExe = Get-ChildItem -Path (Join-Path $TargetRoot "release") -Filter "*.exe" -File -ErrorAction SilentlyContinue |
        Sort-Object Length -Descending | Select-Object -First 1
    if (-not $MainExe) {
        Write-Host "== FAIL: release 目录下找不到主程序 exe" -ForegroundColor Red
        exit 1
    }
    Write-Host ("  主程序: {0} ({1:N1} MB)" -f $MainExe.FullName, ($MainExe.Length / 1MB))
    # 暂存目录与压缩逻辑见下方重试循环（唯一 GUID 目录 + .NET ZipFile）。
    $Readme = @"
Usopp ${Version} (Windows 便携版)

使用方法：
  1. 解压本压缩包到任意目录；
  2. 双击 usopp.exe 运行。

说明：
  - 需要 WebView2 运行时（Windows 10 20H2+ / Windows 11 系统自带；
    如缺失请安装 https://go.microsoft.com/fwlink/p/?LinkId=2124703 ）；
  - 首次运行后，配置文件位于 %APPDATA%\cool.usopp.desktop\config.json。
"@
    $ZipName = "usopp-${Version}-windows-amd64.zip"
    $ZipPath = Join-Path $AssetDir $ZipName

    # 直接调 .NET ZipFile，而非 Compress-Archive：后者在 PS 5.1 下用通配符展开
    # 源目录，刚写完、仍被 Defender / 残留进程短暂锁定的 exe 会抛
    # "文件 ...\usopp.exe 正由另一进程使用"；固定同名 Stage 还会撞上上次残留。
    # 每次重试换一个 GUID 暂存目录 + 短退避，锁一般几百毫秒内释放。Stage 放在
    # 已验证可写且非系统目录的 $TargetRoot 下（本 runner 的 TEMP 是 C:\Windows\TEMP）。
    foreach ($asm in @("System.IO.Compression.FileSystem", "System.IO.Compression.ZipFile")) {
        Add-Type -AssemblyName $asm -ErrorAction SilentlyContinue
    }
    $ZipOk = $false
    for ($Attempt = 1; $Attempt -le 5 -and -not $ZipOk; $Attempt++) {
        $Stage = Join-Path $TargetRoot ("portable-" + [guid]::NewGuid().ToString("N"))
        try {
            New-Item -ItemType Directory -Path $Stage -Force -ErrorAction Stop | Out-Null
            Copy-Item -LiteralPath $MainExe.FullName -Destination (Join-Path $Stage "usopp.exe") -ErrorAction Stop
            $Readme | Out-File (Join-Path $Stage "README.txt") -Encoding utf8
            # CreateFromDirectory 不接受已存在的目标文件；重试前清掉半成品
            if (Test-Path -LiteralPath $ZipPath) {
                Remove-Item -LiteralPath $ZipPath -Force -ErrorAction Stop
            }
            [System.IO.Compression.ZipFile]::CreateFromDirectory($Stage, $ZipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)
            $ZipOk = $true
            Write-Host ("产物: {0}（便携版，暂存 {1}）" -f $ZipName, $Stage)
        } catch {
            Write-Host ("便携 zip 第 {0}/5 次失败: {1}" -f $Attempt, $_.Exception.Message) -ForegroundColor Yellow
            if ($Attempt -lt 5) { Start-Sleep -Milliseconds 1500 }
        } finally {
            # 清理失败不能拖垮兜底产物：被占用就留到下次，最多试三次不致死。
            for ($Cleanup = 1; $Cleanup -le 3; $Cleanup++) {
                try {
                    if (Test-Path -LiteralPath $Stage) {
                        Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction Stop
                    }
                    break
                } catch {
                    if ($Cleanup -lt 3) { Start-Sleep -Milliseconds 500 }
                }
            }
        }
    }
    if (-not $ZipOk) {
        Write-Host "== FAIL: 便携 zip 兜底多次重试后仍失败" -ForegroundColor Red
        exit 1
    }
    $Assets += $ZipName
}

# sha256 指纹留档，格式与 shasum -a 256 输出对齐（小写哈希 + 两个空格 + 文件名）
foreach ($name in $Assets) {
    $Path = Join-Path $AssetDir $name
    $Hash = (Get-FileHash -Algorithm SHA256 -Path $Path).Hash.ToLower()
    "$Hash  $name" | Out-File -FilePath "$Path.sha256" -Encoding ascii
    Write-Host "指纹: $Hash  $name"
}

# ---------- 5. 发布：建 release 并上传附件 ----------
# 仅 tag_push（tag 名形如 vX.Y.Z）时上传；非 tag 构建只验证链路。
# 上传复用 ci/upload-release.sh（bash 脚本，对 Linux/mac/Windows 三端零改动）；
# Windows 侧通过 Git for Windows 自带的 bash 执行，优先 PATH，其次常规安装路径
if ($Ref -like "v*") {
    # 优先从 git.exe 的安装路径反推 Git 自带的 bash（CI 只需 Git for Windows）；
    # 千万不能抓到 C:\WINDOWS\system32\bash.exe——那是 WSL 入口，跑 bash 脚本
    # 会进入 Linux 环境输出乱码、PATH 语义全变，上传必然失败
    $BashExe = $null
    $GitCmd = (Get-Command git -ErrorAction SilentlyContinue).Source
    if ($GitCmd) {
        $GitDir = Split-Path $GitCmd                      # ...\Git\cmd 或 ...\Git\bin
        $GitRoot = Split-Path $GitDir                     # ...\Git
        foreach ($c in @(
            (Join-Path $GitRoot "bin\bash.exe"),
            (Join-Path $GitRoot "usr\bin\bash.exe"),
            (Join-Path $GitDir "bash.exe")
        )) { if (Test-Path $c) { $BashExe = $c; break } }
    }
    if (-not $BashExe) {
        foreach ($c in @("C:\Program Files\Git\bin\bash.exe", "C:\Program Files\Git\usr\bin\bash.exe")) {
            if (Test-Path $c) { $BashExe = $c; break }
        }
    }
    if (-not $BashExe) {
        $Bash = Get-Command bash -ErrorAction SilentlyContinue
        if ($Bash -and $Bash.Source -notlike "*system32*") { $BashExe = $Bash.Source }
    }
    if (-not $BashExe) {
        Write-Host "== FAIL: 找不到 Git for Windows 的 bash，无法调用 upload-release.sh" -ForegroundColor Red
        exit 1
    }
    Write-Host "使用 bash: $BashExe"
    $UploadFiles = @()
    foreach ($name in $Assets) {
        $UploadFiles += "$AssetDir/$name"
        $UploadFiles += "$AssetDir/$name.sha256"
        # 更新包签名（仅 setup.exe 有）：一并上传供更新清单生成使用
        $SigPath = "$AssetDir/$name.sig"
        if (Test-Path $SigPath) { $UploadFiles += $SigPath }
    }
    # 显式合并 stderr 并回显：CI 日志对 bash 子进程的 stderr 捕获不可靠，
    # 上传失败时若不捕获 2>&1，报错会被吞掉只剩一句 FAIL。
    # 2>&1 在 EAP=Stop 下会把 stderr 记录变终止错误（同 makensis 诊断的坑），
    # 临时降到 Continue。
    # 节点 DNS 间歇性故障（zoro v0.1.7/v0.1.9 实测 exit 6/35/11001），curl 内建
    # --retry 只覆盖单次脚本内调用，这里再加外层整体重试：脚本幂等
    # （release 已存在则复用、附件同名覆盖），重跑安全。
    $BashExit = 1
    for ($Attempt = 1; $Attempt -le 3; $Attempt++) {
        Write-Host ("== release 上传（第 {0}/3 次尝试） ==" -f $Attempt)
        $EapBak = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $BashOutput = & $BashExe ci/upload-release.sh @UploadFiles 2>&1
        $BashExit = $LASTEXITCODE
        $ErrorActionPreference = $EapBak
        $BashOutput | ForEach-Object { Write-Host "$_" }
        if ($BashExit -eq 0) { break }
        if ($Attempt -lt 3) {
            Write-Host "上传失败（bash exit=$BashExit），30 秒后重试..." -ForegroundColor Yellow
            Start-Sleep -Seconds 30
        }
    }
    if ($BashExit -ne 0) {
        Write-Host ("== FAIL: release 上传失败（bash exit={0}）" -f $BashExit) -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "非 tag 构建（$Ref），跳过 release 上传"
}

$Summary = if ($HasNsis -or $HasMsi) { ($Assets -join " / ") } else { "便携 zip（安装包被安全软件拦截，见上方 WARN）" }
Write-Host "== OK: usopp Windows 发布完成（$Summary） =="
