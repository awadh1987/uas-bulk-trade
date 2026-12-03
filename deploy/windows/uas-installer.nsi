!include "MUI2.nsh"

!ifndef STAGE_RELEASE
  !define STAGE_RELEASE "..\..\release\UAS-Commercial-Dist"
!endif
!ifndef SRC_ROOT
  !define SRC_ROOT "..\.."
!endif
!ifndef OUTFILE
  !define OUTFILE "..\..\public\downloads\UAS-Setup-Win64.exe"
!endif
!ifndef APP_VERSION
  !define APP_VERSION "1.0.0"
!endif

!define APP_NAME "UAS Trading-YE"
!define APP_PUBLISHER "UAS Trading-YE (trading-ye.online)"
!define APP_URL "https://trading-ye.online"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\UAS Trading-YE"
InstallDirRegKey HKCU "Software\UASTradingYE" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
Unicode true

!define MUI_ICON "${SRC_ROOT}\public\uas-tradingye.ico"
!define MUI_UNICON "${SRC_ROOT}\public\uas-tradingye.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\UAS.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "UAS Desktop & LAN Server" SecMain
  SectionIn RO

  ; Gracefully terminate any running UAS Trading-YE instances before replacing binaries
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Get-NetTCPConnection -LocalPort 3010 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { $p = Get-Process -Id $_ -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq ''node'') { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } } } catch {}; try { Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -like ''*\UAS Trading-YE\*'') -or ($_.ExecutablePath -like ''*\UAS-TradingYE\*'') -or (($_.Name -in @(''msedgewebview2.exe'',''msedge.exe'',''chrome.exe'')) -and (($_.CommandLine -like ''*com.uas.tradingye*'') -or ($_.CommandLine -like ''*UAS-TradingYE*''))) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } catch {}"'

  ; Clean stale compiled runtime assets while preserving customer data in %LOCALAPPDATA%\com.uas.tradingye
  RMDir /r "$INSTDIR\app\.next"
  Delete "$INSTDIR\app\UAS.exe"
  Delete "$INSTDIR\app\server.js"
  RMDir /r "$INSTDIR\UAS.exe.WebView2"

  SetOutPath "$INSTDIR"
  File "${STAGE_RELEASE}\UAS.exe"
  File "${STAGE_RELEASE}\QUICK-START-AR-EN.md"
  File "${STAGE_RELEASE}\UAS-Setup.bat"
  File "${STAGE_RELEASE}\Start-UAS.bat"
  File "${STAGE_RELEASE}\Start-UAS-Local.bat"
  File "${STAGE_RELEASE}\Start-UAS-LAN.bat"

  SetOutPath "$INSTDIR\app"
  File /r "${STAGE_RELEASE}\app\*"

  SetOutPath "$INSTDIR\app\.next"
  File /r "${STAGE_RELEASE}\app\.next\*"

  ; Pre-seed %LOCALAPPDATA%\com.uas.tradingye\uas-enterprise.db on fresh install without overwriting existing DB
  CreateDirectory "$LOCALAPPDATA\com.uas.tradingye"
  IfFileExists "$LOCALAPPDATA\com.uas.tradingye\uas-enterprise.db" skip_template_copy 0
    IfFileExists "$INSTDIR\app\prisma\template.db" 0 skip_template_copy
      CopyFiles /SILENT "$INSTDIR\app\prisma\template.db" "$LOCALAPPDATA\com.uas.tradingye\uas-enterprise.db"
  skip_template_copy:

  ; Allow TCP port 3010 inbound for Office LAN mode
  nsExec::ExecToLog 'netsh advfirewall firewall show rule name="UAS Trading-YE LAN" >nul 2>&1 || netsh advfirewall firewall add rule name="UAS Trading-YE LAN" dir=in action=allow protocol=TCP localport=3010'

  ; Start Menu & Desktop shortcuts
  CreateDirectory "$SMPROGRAMS\UAS Trading-YE"
  CreateShortcut "$SMPROGRAMS\UAS Trading-YE\${APP_NAME}.lnk" "$INSTDIR\UAS.exe" "" "$INSTDIR\app\public\uas-tradingye.ico" 0
  CreateShortcut "$SMPROGRAMS\UAS Trading-YE\UAS Trading-YE Local Standalone.lnk" "$INSTDIR\UAS.exe" "--local --port 3010" "$INSTDIR\app\public\uas-tradingye.ico" 0
  CreateShortcut "$SMPROGRAMS\UAS Trading-YE\UAS Trading-YE Office LAN Server.lnk" "$INSTDIR\UAS.exe" "--lan --port 3010" "$INSTDIR\app\public\uas-tradingye.ico" 0
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\UAS.exe" "" "$INSTDIR\app\public\uas-tradingye.ico" 0

  WriteRegStr HKCU "Software\UASTradingYE" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE" "DisplayIcon" "$INSTDIR\app\public\uas-tradingye.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE" "UninstallString" '"$INSTDIR\Uninstall-UAS-TradingYE.exe"'
  WriteUninstaller "$INSTDIR\Uninstall-UAS-TradingYE.exe"
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\UAS Trading-YE"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\UAS.exe"
  Delete "$INSTDIR\QUICK-START-AR-EN.md"
  Delete "$INSTDIR\UAS-Setup.bat"
  Delete "$INSTDIR\Start-UAS.bat"
  Delete "$INSTDIR\Start-UAS-Local.bat"
  Delete "$INSTDIR\Start-UAS-LAN.bat"
  Delete "$INSTDIR\Uninstall-UAS-TradingYE.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASTradingYE"
  DeleteRegKey HKCU "Software\UASTradingYE"
SectionEnd
