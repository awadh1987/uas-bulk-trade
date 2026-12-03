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

!define APP_NAME "UAS Accounting System"
!define APP_PUBLISHER "UAS ERP Enterprise (trading-ye.online)"
!define APP_URL "https://trading-ye.online"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "C:\UAS"
InstallDirRegKey HKLM "Software\UASAccounting" "InstallDir"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
SetCompressorDictSize 32
Unicode true

!define MUI_ICON "${SRC_ROOT}\public\uas-app.ico"
!define MUI_UNICON "${SRC_ROOT}\public\uas-app.ico"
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

  ; Gracefully terminate any running UAS instances before replacing binaries
  nsExec::ExecToLog 'taskkill.exe /F /IM UAS.exe'
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Get-NetTCPConnection -LocalPort 3000 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { $p = Get-Process -Id $_ -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq ''node'') { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } } } catch {}; try { Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -like ''*\UAS\*'') -or (($_.Name -in @(''msedgewebview2.exe'',''msedge.exe'',''chrome.exe'')) -and (($_.CommandLine -like ''*\UAS\*'') -or ($_.CommandLine -like ''*UAS.exe.WebView2*'') -or ($_.CommandLine -like ''*UAS\EBWebView*'') -or ($_.CommandLine -like ''*UAS\ui-profile*''))) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } catch {}"'

  ; Clean stale compiled runtime assets while preserving customer data in C:\UAS-Data and dev.db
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

  ; Pre-seed C:\UAS-Data\uas-enterprise.db on fresh install without overwriting existing DB
  CreateDirectory "C:\UAS-Data"
  IfFileExists "C:\UAS-Data\uas-enterprise.db" skip_template_copy 0
    IfFileExists "$INSTDIR\app\prisma\template.db" 0 skip_template_copy
      CopyFiles /SILENT "$INSTDIR\app\prisma\template.db" "C:\UAS-Data\uas-enterprise.db"
  skip_template_copy:

  ; Allow TCP port 3000 inbound for Office LAN mode
  nsExec::ExecToLog 'netsh advfirewall firewall show rule name="UAS Accounting LAN" >nul 2>&1 || netsh advfirewall firewall add rule name="UAS Accounting LAN" dir=in action=allow protocol=TCP localport=3000'

  ; Start Menu & Desktop shortcuts
  CreateDirectory "$SMPROGRAMS\UAS Accounting"
  CreateShortcut "$SMPROGRAMS\UAS Accounting\${APP_NAME}.lnk" "$INSTDIR\UAS.exe" "" "$INSTDIR\app\public\uas-app.ico" 0
  CreateShortcut "$SMPROGRAMS\UAS Accounting\UAS Local Standalone.lnk" "$INSTDIR\UAS.exe" "--local" "$INSTDIR\app\public\uas-app.ico" 0
  CreateShortcut "$SMPROGRAMS\UAS Accounting\UAS Office LAN Server.lnk" "$INSTDIR\UAS.exe" "--lan" "$INSTDIR\app\public\uas-app.ico" 0
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\UAS.exe" "" "$INSTDIR\app\public\uas-app.ico" 0

  WriteRegStr HKLM "Software\UASAccounting" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting" "DisplayIcon" "$INSTDIR\app\public\uas-app.ico"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting" "UninstallString" '"$INSTDIR\Uninstall-UAS.exe"'
  WriteUninstaller "$INSTDIR\Uninstall-UAS.exe"
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill.exe /F /IM UAS.exe'
  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\UAS Accounting"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\UAS.exe"
  Delete "$INSTDIR\QUICK-START-AR-EN.md"
  Delete "$INSTDIR\UAS-Setup.bat"
  Delete "$INSTDIR\Start-UAS.bat"
  Delete "$INSTDIR\Start-UAS-Local.bat"
  Delete "$INSTDIR\Start-UAS-LAN.bat"
  Delete "$INSTDIR\Uninstall-UAS.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\UASAccounting"
  DeleteRegKey HKLM "Software\UASAccounting"
SectionEnd
