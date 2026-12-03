#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winhttp.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

static int dir_exists_w(const wchar_t *path) {
  DWORD attr = GetFileAttributesW(path);
  return (attr != INVALID_FILE_ATTRIBUTES) && ((attr & FILE_ATTRIBUTE_DIRECTORY) != 0);
}

static int file_exists_w(const wchar_t *path) {
  DWORD attr = GetFileAttributesW(path);
  return (attr != INVALID_FILE_ATTRIBUTES) && ((attr & FILE_ATTRIBUTE_DIRECTORY) == 0);
}

static void ensure_dir_w(const wchar_t *path) {
  wchar_t tmp[MAX_PATH];
  size_t len = wcslen(path);
  if (len == 0 || len >= MAX_PATH) return;
  wcscpy_s(tmp, MAX_PATH, path);
  for (size_t i = 0; i < len; i++) {
    if (tmp[i] == L'\\' || tmp[i] == L'/') {
      wchar_t prev = tmp[i];
      if (i >= 2 && !(i == 2 && tmp[1] == L':')) {
        tmp[i] = L'\0';
        CreateDirectoryW(tmp, NULL);
        tmp[i] = prev;
      }
    }
  }
  CreateDirectoryW(tmp, NULL);
}

static void append_log_line(const wchar_t *logPath, const wchar_t *msg) {
  HANDLE hFile = CreateFileW(
    logPath,
    FILE_APPEND_DATA,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    NULL,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    NULL
  );
  if (hFile == INVALID_HANDLE_VALUE) return;

  SYSTEMTIME st;
  GetLocalTime(&st);
  char header[64];
  _snprintf_s(
    header,
    sizeof(header),
    _TRUNCATE,
    "[%04u-%02u-%02uT%02u:%02u:%02u] ",
    st.wYear,
    st.wMonth,
    st.wDay,
    st.wHour,
    st.wMinute,
    st.wSecond
  );

  DWORD written = 0;
  WriteFile(hFile, header, (DWORD)strlen(header), &written, NULL);

  char utf8Buf[2048];
  int utf8Len = WideCharToMultiByte(CP_UTF8, 0, msg, -1, utf8Buf, sizeof(utf8Buf) - 2, NULL, NULL);
  if (utf8Len > 1) {
    utf8Buf[utf8Len - 1] = '\r';
    utf8Buf[utf8Len] = '\n';
    WriteFile(hFile, utf8Buf, (DWORD)(utf8Len + 1), &written, NULL);
  }
  CloseHandle(hFile);
}

static int starts_with_ci(const wchar_t *str, const wchar_t *prefix) {
  size_t plen = wcslen(prefix);
  return _wcsnicmp(str, prefix, plen) == 0;
}

static int file_is_nonempty_w(const wchar_t *path) {
  WIN32_FILE_ATTRIBUTE_DATA data;
  if (!GetFileAttributesExW(path, GetFileExInfoStandard, &data)) return 0;
  if (data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) return 0;
  return (data.nFileSizeHigh > 0 || data.nFileSizeLow > 0);
}

static int is_lan_mode_configured(const wchar_t *runtimeJsonPath) {
  HANDLE h = CreateFileW(runtimeJsonPath, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return 0;
  char raw[4096];
  char compact[4096];
  DWORD nread = 0;
  int found = 0;
  if (ReadFile(h, raw, sizeof(raw) - 1, &nread, NULL)) {
    size_t j = 0;
    for (DWORD i = 0; i < nread && j + 1 < sizeof(compact); i++) {
      char c = raw[i];
      if (c != ' ' && c != '\t' && c != '\r' && c != '\n') {
        if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
        compact[j++] = c;
      }
    }
    compact[j] = '\0';
    if (strstr(compact, "\"mode\":\"lan\"") != NULL) {
      found = 1;
    }
  }
  CloseHandle(h);
  return found;
}

static int is_server_healthy(int port) {
  int healthy = 0;
  HINTERNET hSession = WinHttpOpen(L"UasLauncher/1.0", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!hSession) return 0;

  WinHttpSetTimeouts(hSession, 1000, 1000, 1000, 1000);
  HINTERNET hConnect = WinHttpConnect(hSession, L"127.0.0.1", (INTERNET_PORT)port, 0);
  if (hConnect) {
    HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"GET", L"/api/public/verify", NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
    if (hRequest) {
      if (WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
          WinHttpReceiveResponse(hRequest, NULL)) {
        DWORD statusCode = 0;
        DWORD size = sizeof(statusCode);
        if (WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &size, WINHTTP_NO_HEADER_INDEX)) {
          if (statusCode >= 200 && statusCode < 500) {
            healthy = 1;
          }
        }
      }
      WinHttpCloseHandle(hRequest);
    }
    WinHttpCloseHandle(hConnect);
  }
  WinHttpCloseHandle(hSession);
  return healthy;
}

static void open_app_window(const wchar_t *url, int browserTabMode) {
  wchar_t localAppData[MAX_PATH] = L"";
  GetEnvironmentVariableW(L"LOCALAPPDATA", localAppData, MAX_PATH);

  if (!browserTabMode && localAppData[0] != L'\0') {
    wchar_t uiProfileDir[MAX_PATH];
    _snwprintf_s(uiProfileDir, MAX_PATH, _TRUNCATE, L"%s\\com.uas.tradingye\\ui-profile", localAppData);
    ensure_dir_w(uiProfileDir);

    wchar_t pf[MAX_PATH] = L"";
    wchar_t pfx86[MAX_PATH] = L"";
    GetEnvironmentVariableW(L"ProgramFiles", pf, MAX_PATH);
    GetEnvironmentVariableW(L"ProgramFiles(x86)", pfx86, MAX_PATH);

    wchar_t candidates[5][MAX_PATH];
    int count = 0;
    if (pfx86[0]) _snwprintf_s(candidates[count++], MAX_PATH, _TRUNCATE, L"%s\\Microsoft\\Edge\\Application\\msedge.exe", pfx86);
    if (pf[0]) _snwprintf_s(candidates[count++], MAX_PATH, _TRUNCATE, L"%s\\Microsoft\\Edge\\Application\\msedge.exe", pf);
    if (pf[0]) _snwprintf_s(candidates[count++], MAX_PATH, _TRUNCATE, L"%s\\Google\\Chrome\\Application\\chrome.exe", pf);
    if (pfx86[0]) _snwprintf_s(candidates[count++], MAX_PATH, _TRUNCATE, L"%s\\Google\\Chrome\\Application\\chrome.exe", pfx86);
    _snwprintf_s(candidates[count++], MAX_PATH, _TRUNCATE, L"%s\\Google\\Chrome\\Application\\chrome.exe", localAppData);

    for (int i = 0; i < count; i++) {
      if (file_exists_w(candidates[i])) {
        wchar_t cmdLine[2048];
        _snwprintf_s(
          cmdLine,
          2048,
          _TRUNCATE,
          L"\"%s\" --app=\"%s\" --user-data-dir=\"%s\" --no-first-run --no-default-browser-check --disable-extensions --disable-component-extensions-with-background-pages --disable-features=Translate --window-size=1366,840",
          candidates[i],
          url,
          uiProfileDir
        );
        STARTUPINFOW si;
        PROCESS_INFORMATION pi;
        ZeroMemory(&si, sizeof(si));
        ZeroMemory(&pi, sizeof(pi));
        si.cb = sizeof(si);
        if (CreateProcessW(candidates[i], cmdLine, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
          CloseHandle(pi.hThread);
          CloseHandle(pi.hProcess);
          return;
        }
      }
    }
  }

  ShellExecuteW(NULL, L"open", url, NULL, NULL, SW_SHOWNORMAL);
}

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, PWSTR pCmdLine, int nCmdShow) {
  (void)hInstance;
  (void)hPrevInstance;
  (void)pCmdLine;
  (void)nCmdShow;

  wchar_t exePath[MAX_PATH];
  DWORD modLen = GetModuleFileNameW(NULL, exePath, MAX_PATH);
  if (modLen == 0 || modLen >= MAX_PATH) {
    MessageBoxW(NULL, L"Unable to determine UAS executable directory.", L"UAS Accounting System", MB_ICONERROR);
    return 1;
  }

  wchar_t baseDir[MAX_PATH];
  wcscpy_s(baseDir, MAX_PATH, exePath);
  wchar_t *lastSlash = wcsrchr(baseDir, L'\\');
  if (lastSlash) *lastSlash = L'\0';

  wchar_t appDir[MAX_PATH];
  wchar_t subApp[MAX_PATH];
  wchar_t subServerJs[MAX_PATH];
  _snwprintf_s(subApp, MAX_PATH, _TRUNCATE, L"%s\\app", baseDir);
  _snwprintf_s(subServerJs, MAX_PATH, _TRUNCATE, L"%s\\server.js", subApp);
  if (dir_exists_w(subApp) && file_exists_w(subServerJs)) {
    wcscpy_s(appDir, MAX_PATH, subApp);
  } else {
    wcscpy_s(appDir, MAX_PATH, baseDir);
  }

  wchar_t serverJs[MAX_PATH];
  _snwprintf_s(serverJs, MAX_PATH, _TRUNCATE, L"%s\\server.js", appDir);
  if (!file_exists_w(serverJs)) {
    wchar_t errMsg[MAX_PATH + 64];
    _snwprintf_s(errMsg, MAX_PATH + 64, _TRUNCATE, L"Runtime file missing: %s", serverJs);
    MessageBoxW(NULL, errMsg, L"UAS Accounting System", MB_ICONERROR);
    return 1;
  }

  wchar_t dataDir[MAX_PATH] = L"C:\\UAS-TradingYE-Data";
  if (!starts_with_ci(baseDir, L"C:\\UAS-TradingYE") && !dir_exists_w(dataDir)) {
    wchar_t parentDir[MAX_PATH];
    wcscpy_s(parentDir, MAX_PATH, baseDir);
    wchar_t *pSlash = wcsrchr(parentDir, L'\\');
    if (pSlash) *pSlash = L'\0';
    _snwprintf_s(dataDir, MAX_PATH, _TRUNCATE, L"%s\\UAS-TradingYE-Data", parentDir);
  }
  ensure_dir_w(dataDir);
  if (!dir_exists_w(dataDir)) {
    wchar_t localAppData[MAX_PATH] = L"";
    GetEnvironmentVariableW(L"LOCALAPPDATA", localAppData, MAX_PATH);
    if (localAppData[0]) {
      _snwprintf_s(dataDir, MAX_PATH, _TRUNCATE, L"%s\\com.uas.tradingye\\data", localAppData);
      ensure_dir_w(dataDir);
    }
  }

  wchar_t logDir[MAX_PATH];
  _snwprintf_s(logDir, MAX_PATH, _TRUNCATE, L"%s\\logs", dataDir);
  ensure_dir_w(logDir);

  wchar_t serverLogPath[MAX_PATH];
  _snwprintf_s(serverLogPath, MAX_PATH, _TRUNCATE, L"%s\\uas-server.log", logDir);

  wchar_t activeDbPath[MAX_PATH];
  wchar_t templateDbPath[MAX_PATH];
  _snwprintf_s(activeDbPath, MAX_PATH, _TRUNCATE, L"%s\\uas-enterprise.db", dataDir);
  _snwprintf_s(templateDbPath, MAX_PATH, _TRUNCATE, L"%s\\prisma\\template.db", appDir);
  if (!file_is_nonempty_w(activeDbPath) && file_exists_w(templateDbPath)) {
    CopyFileW(templateDbPath, activeDbPath, FALSE);
  }

  int modeLan = 0;
  int port = 3010;
  int noBrowser = 0;
  int browserTabMode = 0;

  wchar_t runtimeJsonPath[MAX_PATH];
  _snwprintf_s(runtimeJsonPath, MAX_PATH, _TRUNCATE, L"%s\\uas.runtime.json", dataDir);
  if (is_lan_mode_configured(runtimeJsonPath)) {
    modeLan = 1;
  }

  int argc = 0;
  LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (argv) {
    for (int i = 1; i < argc; i++) {
      if (_wcsicmp(argv[i], L"--lan") == 0) modeLan = 1;
      else if (_wcsicmp(argv[i], L"--local") == 0) modeLan = 0;
      else if (_wcsicmp(argv[i], L"--no-browser") == 0) noBrowser = 1;
      else if (_wcsicmp(argv[i], L"--browser") == 0) browserTabMode = 1;
      else if (_wcsicmp(argv[i], L"--port") == 0 && i + 1 < argc) {
        int parsedPort = _wtoi(argv[i + 1]);
        if (parsedPort > 0 && parsedPort < 65536) port = parsedPort;
        i++;
      }
    }
    LocalFree(argv);
  }

  wchar_t localUrl[64];
  _snwprintf_s(localUrl, 64, _TRUNCATE, L"http://127.0.0.1:%d", port);

  if (is_server_healthy(port)) {
    if (!noBrowser) open_app_window(localUrl, browserTabMode);
    return 0;
  }

  wchar_t nodeExe[MAX_PATH];
  _snwprintf_s(nodeExe, MAX_PATH, _TRUNCATE, L"%s\\runtime\\node.exe", appDir);
  if (!file_exists_w(nodeExe)) {
    wcscpy_s(nodeExe, MAX_PATH, L"node.exe");
  }

  wchar_t dbUrl[MAX_PATH + 16];
  wchar_t slashDbPath[MAX_PATH];
  wcscpy_s(slashDbPath, MAX_PATH, activeDbPath);
  for (size_t i = 0; slashDbPath[i] != L'\0'; i++) {
    if (slashDbPath[i] == L'\\') slashDbPath[i] = L'/';
  }
  _snwprintf_s(dbUrl, MAX_PATH + 16, _TRUNCATE, L"file:%s", slashDbPath);

  wchar_t licensePath[MAX_PATH];
  _snwprintf_s(licensePath, MAX_PATH, _TRUNCATE, L"%s\\license.uas", dataDir);

  wchar_t portStr[16];
  _snwprintf_s(portStr, 16, _TRUNCATE, L"%d", port);

  SetEnvironmentVariableW(L"NODE_ENV", L"production");
  SetEnvironmentVariableW(L"PORT", portStr);
  SetEnvironmentVariableW(L"HOSTNAME", modeLan ? L"0.0.0.0" : L"127.0.0.1");
  SetEnvironmentVariableW(L"DATABASE_URL", dbUrl);
  SetEnvironmentVariableW(L"UAS_DATA_DIR", dataDir);
  SetEnvironmentVariableW(L"UAS_LICENSE_PATH", licensePath);
  SetEnvironmentVariableW(L"UAS_BUILD_TARGET", L"desktop");
  SetEnvironmentVariableW(L"NEXT_PUBLIC_UAS_BUILD_TARGET", L"desktop");
  SetEnvironmentVariableW(L"NEXT_PUBLIC_ENABLE_PLATFORM_ADMIN", L"0");
  SetEnvironmentVariableW(L"APP_DOMAIN", L"trading-ye.online");
  SetEnvironmentVariableW(L"NEXT_PUBLIC_APP_DOMAIN", L"trading-ye.online");
  SetEnvironmentVariableW(L"NEXT_PUBLIC_APP_URL", L"https://trading-ye.online");

  append_log_line(serverLogPath, L"Starting UAS desktop standalone runtime...");

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;

  HANDLE hLogFile = CreateFileW(
    serverLogPath,
    FILE_APPEND_DATA,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    &sa,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    NULL
  );

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);
  if (hLogFile != INVALID_HANDLE_VALUE) {
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.hStdOutput = hLogFile;
    si.hStdError = hLogFile;
    si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  } else {
    si.dwFlags = STARTF_USESHOWWINDOW;
  }
  si.wShowWindow = SW_HIDE;

  wchar_t nodeCmdLine[MAX_PATH * 2 + 16];
  _snwprintf_s(nodeCmdLine, sizeof(nodeCmdLine) / sizeof(wchar_t), _TRUNCATE, L"\"%s\" \"%s\"", nodeExe, serverJs);

  if (!CreateProcessW(
        file_exists_w(nodeExe) ? nodeExe : NULL,
        nodeCmdLine,
        NULL,
        NULL,
        TRUE,
        CREATE_NO_WINDOW,
        NULL,
        appDir,
        &si,
        &pi)) {
    if (hLogFile != INVALID_HANDLE_VALUE) CloseHandle(hLogFile);
    append_log_line(serverLogPath, L"ERROR: Failed to launch runtime/node.exe.");
    MessageBoxW(NULL, L"Failed to start UAS bundled Node.js runtime.", L"UAS Accounting System", MB_ICONERROR);
    return 1;
  }

  if (hLogFile != INVALID_HANDLE_VALUE) CloseHandle(hLogFile);

  if (!noBrowser) {
    for (int attempt = 0; attempt < 50; attempt++) {
      if (WaitForSingleObject(pi.hProcess, 0) != WAIT_TIMEOUT) break;
      if (is_server_healthy(port)) break;
      Sleep(400);
    }
    open_app_window(localUrl, browserTabMode);
  }

  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD exitCode = 0;
  GetExitCodeProcess(pi.hProcess, &exitCode);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return (int)exitCode;
}
