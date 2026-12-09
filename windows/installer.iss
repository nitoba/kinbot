; The one-click installer: Kinbot-Setup-<version>.exe, built by windows\build-installer.ps1.
; It installs the portable bundle per user into %LOCALAPPDATA%\Programs\Kinbot, the same folder
; Kinbot.exe installs itself into, so the installer and the portable bundle upgrade each other.
#define MyAppName "Kinbot"
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#define MyAppPublisher "Kinbot Authors"
#define MyAppURL "https://github.com/nitoba/kinbot"
#define MyAppExeName "Kinbot.exe"
#ifndef MySourceDir
  #define MySourceDir "..\dist\windows\Kinbot-" + MyAppVersion + "-win64"
#endif

[Setup]
; Kinbot's own id: it identifies the install for upgrades and Apps & Features, so never change it.
AppId={{AC75C8E7-0AD0-422E-99B0-FC6BB27A1A5B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\Programs\{#MyAppName}
; fork: an install from before the rename lives in Programs\Threebot; always install into Programs\Kinbot (PrepareToInstall renames the old
; folder first), or the launcher would look for its app in a folder this install isn't in.
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputBaseFilename=Kinbot-Setup-{#MyAppVersion}
SetupIconFile={#MySourceDir}\kinbot.ico
UninstallDisplayIcon={app}\kinbot.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Replace the app and Node instead of overlaying them: a file the new version dropped (a stale
; package left in server\node_modules) must not linger and shadow its replacement.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"
; fork: what an install from before the rename left under the old names: the launcher, its icon and the shortcuts.
Type: files; Name: "{app}\Threebot.exe"
Type: files; Name: "{app}\threebot.ico"
Type: files; Name: "{userprograms}\Threebot.lnk"
Type: files; Name: "{userstartup}\Threebot.lnk"
Type: files; Name: "{userdesktop}\Threebot.lnk"
; fork: the runtime folder is replaced whole, so an upgrade between a Node and a Bun build leaves only the
; new bundle's runtime (node.exe or bun.exe) and the launcher never finds the old one next to it.

[Files]
Source: "{#MySourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Kinbot.exe rewrites the Start Menu and Startup shortcuts on every run, so they are always made.
Name: "{userprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\kinbot.ico"; AppUserModelID: "{#MyAppName}"
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--background"; WorkingDir: "{app}"; IconFilename: "{app}\kinbot.ico"; Comment: "{#MyAppName} gateway"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\kinbot.ico"; AppUserModelID: "{#MyAppName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent
; A silent upgrade stopped the gateway: start it again without opening a window.
Filename: "{app}\{#MyAppExeName}"; Parameters: "--background"; Flags: nowait; Check: WizardSilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"
Type: files; Name: "{app}\Kinbot.exe"
Type: files; Name: "{app}\kinbot.ico"
; Kinbot.exe writes these itself too, so the uninstaller may not have a record of them.
Type: files; Name: "{userprograms}\{#MyAppName}.lnk"
Type: files; Name: "{userstartup}\{#MyAppName}.lnk"

[Code]
function KinbotHome(): String;
begin
  Result := GetEnv('KINBOT_HOME');
  if Result = '' then
    Result := ExpandConstant('{%USERPROFILE}\.kinbot');
  // fork: not moved yet (Kinbot.exe or the gateway does that on its next run): the gateway's pid is still under the old name.
  if (GetEnv('KINBOT_HOME') = '') and (not DirExists(Result)) and DirExists(ExpandConstant('{%USERPROFILE}\.threebot')) then
    Result := ExpandConstant('{%USERPROFILE}\.threebot');
end;

// The gateway runs node.exe (or bun.exe, in a Bun build) from {app}\runtime and holds the app's
// files: stop it the way Kinbot.exe does (its pid file), so an upgrade replaces them and the new
// version starts. The image filter keeps a stale pid that Windows gave to another program from
// killing that program.
procedure StopGateway();
var
  PidFile: String;
  Pid: AnsiString;
  ResultCode: Integer;
begin
  PidFile := KinbotHome() + '\gateway.pid';
  if not LoadStringFromFile(PidFile, Pid) then
    Exit;
  if StrToIntDef(Trim(String(Pid)), 0) > 0 then
  begin
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /FI "PID eq ' + Trim(String(Pid)) + '" /FI "IMAGENAME eq node.exe"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    // fork: the same for a gateway on Bun. Installing a Bun build over a Node one (or back) must stop the
    // old runtime, and each filter still only matches its own image name.
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /FI "PID eq ' + Trim(String(Pid)) + '" /FI "IMAGENAME eq bun.exe"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
  DeleteFile(PidFile);
  Sleep(700);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  OldDir, NewDir: String;
begin
  StopGateway();
  // fork: an install from before the rename lives in Programs\Threebot. One rename moves it to Programs\Kinbot (the same
  // folder, so nothing is copied); [InstallDelete] then clears the files it had under the old names.
  OldDir := ExpandConstant('{localappdata}\Programs\Threebot');
  NewDir := ExpandConstant('{localappdata}\Programs\{#MyAppName}');
  if DirExists(OldDir) and (not DirExists(NewDir)) then
    RenameFile(OldDir, NewDir);
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    StopGateway();
end;
