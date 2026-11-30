// Windows-only tray UI and console-free task launcher. No third-party runtime.
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Linq;
using System.Drawing;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Security.Cryptography;
using System.Runtime.InteropServices;

public class ReaderService {
    public string Id, Name, TaskName, Execute, Arguments, WorkingDirectory, LogDirectory;
    public string ControlMode;
    public bool? UsesGpu;
    public string[] HealthUrls;
}
public class GpuEntry { public string ServiceId,ContainerId,Name; public bool Stopped; }
public class GpuState { public int Version=1; public bool Paused; public string Phase="active"; public GpuEntry[] Entries=new GpuEntry[0]; public string[] Errors=new string[0]; }
public class DockerStartupSettings { public bool Enabled; public int DelaySeconds=30; }
public class ReaderConfig { public string Root; public ReaderService[] Services; public DockerStartupSettings DockerStartup; }
static class TrayProgram {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    public static string Quote(string s) { return "\"" + s.Replace("\"", "\\\"") + "\""; }
    public static ReaderConfig Read(string path) { return Json.Deserialize<ReaderConfig>(File.ReadAllText(path, Encoding.UTF8)); }
    public static string Identity(string path) {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(path).ToLowerInvariant()))).Replace("-", "").Substring(0, 16);
    }
    public static ProcessStartInfo Hidden(string exe, string args, string cwd) {
        return new ProcessStartInfo(exe, args) { WorkingDirectory=cwd, UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true };
    }
    static void Rotate(string path) {
        if (File.Exists(path) && new FileInfo(path).Length > 2*1024*1024) {
            if (File.Exists(path+".previous")) File.Delete(path+".previous");
            File.Move(path, path+".previous");
        }
    }
    public static void WriteJson(string path, object value) {
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        File.WriteAllText(path, Json.Serialize(value), new UTF8Encoding(false));
    }
    public static int Run(string exe, string args, string cwd, string logPrefix) {
        Directory.CreateDirectory(Path.GetDirectoryName(logPrefix));
        Rotate(logPrefix+".stdout.log"); Rotate(logPrefix+".stderr.log");
        using(var stdout=new FileStream(logPrefix+".stdout.log", FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
        using(var stderr=new FileStream(logPrefix+".stderr.log", FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
        using(var p=new Process { StartInfo=Hidden(exe,args,cwd) }) {
            p.Start(); p.StandardInput.Close();
            WriteJson(logPrefix+".json", new { status="running", pid=p.Id, wrapperPid=Process.GetCurrentProcess().Id, started=DateTimeOffset.Now.ToString("o") });
            var a=p.StandardOutput.BaseStream.CopyToAsync(stdout); var b=p.StandardError.BaseStream.CopyToAsync(stderr);
            p.WaitForExit(); Task.WaitAll(new[]{a,b},5000);
            WriteJson(logPrefix+".json",new {status=p.ExitCode==0?"finished":"failed", exitCode=p.ExitCode, finished=DateTimeOffset.Now.ToString("o")});
            return p.ExitCode;
        }
    }
    public static string Probe(ReaderService service) {
        foreach(var url in service.HealthUrls ?? new string[0]) {
            try {
                var r=(HttpWebRequest)WebRequest.Create(url); r.Proxy=null; r.Timeout=1800; r.ReadWriteTimeout=1800;
                r.Headers["X-Book-Assistant"]="1";
                using(var response=(HttpWebResponse)r.GetResponse())
                using(var reader=new StreamReader(response.GetResponseStream())) {
                    var data=new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string,object>>(reader.ReadToEnd());
                    object ready;
                    if (!data.TryGetValue("ready",out ready) || !(ready is bool) || !(bool)ready) return "未就绪";
                }
            } catch(WebException e) {
                var denied=e.Response as HttpWebResponse;
                if(denied!=null && denied.StatusCode==HttpStatusCode.Forbidden) { denied.Dispose();return "HTTP 在线（访问受限）"; }
                if(denied!=null)denied.Dispose();return "未连接 / 启动中";
            } catch { return "未连接 / 启动中"; }
        }
        return service.HealthUrls!=null && service.HealthUrls.Length>0 ? "运行正常" : "未配置检测";
    }
    [STAThread] static int Main(string[] args) {
        string configPath=null;
        try {
            if(args.Length<2) throw new ArgumentException("Usage: --tray|--show|--job|--status config.json [service-id|report.json]");
            configPath=Path.GetFullPath(args[1]); var cfg=Read(configPath);
            if(args[0]=="--job") {
                var service=cfg.Services.Single(s=>s.Id==args[2]);
                return Run(service.Execute,service.Arguments,service.WorkingDirectory,Path.Combine(cfg.Root,"runtime","tray",service.Id));
            }
            if(args[0]=="--status") {
                WriteJson(args[2], cfg.Services.Select(s=>new {s.Id,s.Name,status=Probe(s)}).ToArray()); return 0;
            }
            string key=Identity(configPath); bool created;
            using(var guard=new Mutex(true,"Local\\ReadingAssistantTray-"+key,out created))
            using(var show=new EventWaitHandle(false,EventResetMode.AutoReset,"Local\\ReadingAssistantTrayShow-"+key)) {
                if(!created) { if(args[0]=="--show") show.Set(); return 0; }
                Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new ServiceTray(cfg,configPath,show,args[0]=="--show"));
            }
            return 0;
        } catch(Exception e) {
            if(configPath!=null) try { File.AppendAllText(Path.Combine(Path.GetDirectoryName(configPath),"tray-errors.log"),DateTimeOffset.Now+" "+e+Environment.NewLine); } catch {}
            return 1;
        }
    }
}
sealed class ServiceTray : ApplicationContext {
    readonly ReaderConfig config;
    readonly string configPath;
    readonly NotifyIcon tray;
    readonly Form panel;
    readonly Label[] labels;
    readonly ToolStripMenuItem[] menuLabels;
    readonly System.Windows.Forms.Timer timer;
    readonly EventWaitHandle showEvent;
    readonly Icon icon;
    readonly Label dockerStartupLabel;
    readonly Button dockerStartupButton;
    readonly Label gpuLabel;
    readonly Button gpuReleaseButton, gpuRestoreButton;
    readonly ToolStripMenuItem gpuReleaseMenu, gpuRestoreMenu;
    readonly Button[] actionButtons;
    readonly System.Collections.Generic.HashSet<string> controlsRunning=new System.Collections.Generic.HashSet<string>();
    GpuState gpuState=new GpuState();
    bool gpuControlRunning, gpuStateInvalid;
    bool dockerStartupRunning;
    int dockerStartupRequests;
    bool probing, exiting;
    DateTime nextProbe=DateTime.MinValue;
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    static Icon MakeIcon() {
        using(var bitmap=new Bitmap(32,32)) using(var g=Graphics.FromImage(bitmap)) {
            g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            using(var b=new SolidBrush(Color.FromArgb(28,111,93))) g.FillEllipse(b,1,1,30,30);
            using(var p=new Pen(Color.White,2)) { g.DrawRectangle(p,8,8,16,17); g.DrawLine(p,16,9,16,24); }
            IntPtr h=bitmap.GetHicon(); try { return (Icon)Icon.FromHandle(h).Clone(); } finally { DestroyIcon(h); }
        }
    }
    public ServiceTray(ReaderConfig cfg,string path,EventWaitHandle show,bool visible) {
        config=cfg;configPath=path;showEvent=show;icon=MakeIcon();
        bool manageDocker=cfg.DockerStartup!=null && cfg.DockerStartup.Enabled;
        int dockerRow=manageDocker?40:0;
        bool manageGpu=cfg.Services.Any(IsGpu);
        int gpuRow=manageGpu?72:0;
        panel=new Form { Text="阅读助手 · 本机服务",ClientSize=new Size(670,180+dockerRow+gpuRow+cfg.Services.Length*64),StartPosition=FormStartPosition.CenterScreen,
            FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,Icon=icon,Font=new Font("Microsoft YaHei UI",10),BackColor=Color.FromArgb(247,249,248) };
        panel.Controls.Add(new Label {Text="阅读助手 · 本机服务",Font=new Font("Microsoft YaHei UI",16,FontStyle.Bold),AutoSize=true,Location=new Point(24,20)});
        panel.Controls.Add(new Label {Text="服务在后台运行。关闭此面板后，可从右下角托盘再次打开。",AutoSize=true,Location=new Point(24,59),ForeColor=Color.DimGray});
        var menu=new ContextMenuStrip(); menu.Items.Add("打开服务面板",null,(s,e)=>ShowPanel()); menu.Items.Add(new ToolStripSeparator());
        if(manageDocker) {
            dockerStartupLabel=new Label {Text="Docker：等待后台启动…",AutoSize=false,Size=new Size(445,28),Location=new Point(25,92),ForeColor=Color.DimGray};
            panel.Controls.Add(dockerStartupLabel);
            dockerStartupButton=new Button {Text="启动 Docker",Location=new Point(485,85),Size=new Size(140,31)};
            dockerStartupButton.Click+=(s,e)=>StartDocker();panel.Controls.Add(dockerStartupButton);
            menu.Items.Add("启动 Docker / 加载依赖",null,(s,e)=>StartDocker());menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Docker 启动日志",null,(s,e)=>OpenLogs(new ReaderService {LogDirectory=Path.Combine(config.Root,"runtime","tray")}));
        }
        if(manageGpu){
            int y=85+dockerRow;
            gpuLabel=new Label {Text="GPU：正在检查…",AutoSize=false,Size=new Size(310,27),Location=new Point(25,y+7),ForeColor=Color.DimGray};panel.Controls.Add(gpuLabel);
            gpuReleaseButton=new Button {Name="gpu-release",Text="释放显存",Location=new Point(345,y),Size=new Size(127,31)};
            gpuRestoreButton=new Button {Name="gpu-restore",Text="恢复 GPU 服务",Location=new Point(485,y),Size=new Size(140,31)};
            gpuReleaseButton.Click+=(s,e)=>ControlGpu("release");gpuRestoreButton.Click+=(s,e)=>ControlGpu("restore");
            panel.Controls.Add(gpuReleaseButton);panel.Controls.Add(gpuRestoreButton);
            panel.Controls.Add(new Label {Text="仅停止 GPU 容器；恢复时只启动本次关闭的服务。",AutoSize=true,Location=new Point(25,y+40),ForeColor=Color.DimGray,Font=new Font("Microsoft YaHei UI",9)});
            gpuReleaseMenu=new ToolStripMenuItem("释放 GPU 显存",null,(s,e)=>ControlGpu("release"));
            gpuRestoreMenu=new ToolStripMenuItem("恢复 GPU 服务",null,(s,e)=>ControlGpu("restore"));
            menu.Items.Add(gpuReleaseMenu);menu.Items.Add(gpuRestoreMenu);
            menu.Items.Add("GPU 操作日志",null,(s,e)=>OpenLogs(new ReaderService{LogDirectory=Path.Combine(config.Root,"runtime","tray")}));
            menu.Items.Add(new ToolStripSeparator());
        }
        labels=new Label[cfg.Services.Length];menuLabels=new ToolStripMenuItem[cfg.Services.Length];actionButtons=new Button[cfg.Services.Length];
        for(int i=0;i<cfg.Services.Length;i++) {
            var service=cfg.Services[i];int y=103+dockerRow+gpuRow+i*64;
            panel.Controls.Add(new Label {Text=service.Name,AutoSize=true,Location=new Point(25,y)});
            labels[i]=new Label {Text="正在检查…",AutoSize=true,Location=new Point(200,y),ForeColor=Color.DimGray}; panel.Controls.Add(labels[i]);
            var logs=new Button {Text="日志",Location=new Point(400,y-5),Size=new Size(72,31)};
            logs.Click+=(s,e)=>OpenLogs(service);panel.Controls.Add(logs);
            var action=new Button {Text=service.Id=="code"?"检查依赖":"启动 / 重启",Location=new Point(485,y-5),Size=new Size(140,31)};
            actionButtons[i]=action;
            action.Click+=(s,e)=>Control(service,action);panel.Controls.Add(action);
            var item=new ToolStripMenuItem(service.Name+" · 检查中"); menuLabels[i]=item;
            item.DropDownItems.Add("打开日志",null,(s,e)=>OpenLogs(service));
            item.DropDownItems.Add(service.Id=="code"?"检查 / 加载依赖":"启动 / 重启",null,(s,e)=>Control(service,action));menu.Items.Add(item);
        }
        var refresh=new Button {Text="刷新状态",Location=new Point(24,panel.ClientSize.Height-52),Size=new Size(110,32)};
        refresh.Click+=(s,e)=>{nextProbe=DateTime.MinValue;RefreshStatus();};panel.Controls.Add(refresh);
        panel.Controls.Add(new Label {Text=manageDocker?"Docker 由托盘启动；退出托盘不会停止容器。":"退出托盘不会停止服务；自启由已有配置管理。",AutoSize=true,Location=new Point(155,panel.ClientSize.Height-44),ForeColor=Color.DimGray});
        panel.FormClosing+=(s,e)=>{if(!exiting){e.Cancel=true;panel.Hide();}};
        IntPtr handle=panel.Handle;
        menu.Items.Add(new ToolStripSeparator()); menu.Items.Add("退出托盘（服务继续运行）",null,(s,e)=>ExitThread());
        tray=new NotifyIcon {Icon=icon,Text="阅读助手 · 本机服务",ContextMenuStrip=menu,Visible=true};
        tray.DoubleClick+=(s,e)=>ShowPanel();
        timer=new System.Windows.Forms.Timer {Interval=1000};
        timer.Tick+=(s,e)=>{if(showEvent.WaitOne(0))ShowPanel();if(DateTime.Now>=nextProbe)RefreshStatus();};timer.Start();
        ReadGpuState();UpdateControlButtons();RefreshStatus();if(visible)ShowPanel();
        if(manageDocker)ScheduleDocker();
    }
    async void ScheduleDocker(){
        int delay=Math.Max(0,Math.Min(300,config.DockerStartup.DelaySeconds));
        dockerStartupLabel.Text="Docker：将在 "+delay+" 秒后检查并启动";
        await Task.Delay(delay*1000);
        while(!exiting&&dockerStartupRequests==0&&(gpuControlRunning||controlsRunning.Count>0))await Task.Delay(1000);
        if(!exiting && dockerStartupRequests==0)StartDocker();
    }
    async void StartDocker(){
        if(exiting||dockerStartupRunning||gpuControlRunning||controlsRunning.Count>0)return;
        dockerStartupRequests++;dockerStartupRunning=true;UpdateControlButtons();
        dockerStartupLabel.Text="Docker：正在启动并预热依赖…";
        try {
            string ps=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"System32","WindowsPowerShell","v1.0","powershell.exe");
            string args="-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "+TrayProgram.Quote(Path.Combine(config.Root,"tools","start-docker-from-tray.ps1"))+" -Config "+TrayProgram.Quote(configPath);
            int code=await Task.Run(()=>TrayProgram.Run(ps,args,config.Root,Path.Combine(config.Root,"runtime","tray","docker-bootstrap")));
            if(exiting)return;
            dockerStartupLabel.Text=code==0?"Docker：启动与依赖预热完成":"Docker：启动或预热失败，可重试并查看日志";
            dockerStartupLabel.ForeColor=code==0?Color.SeaGreen:Color.DarkOrange;
            if(code!=0)tray.ShowBalloonTip(5000,"阅读助手","Docker 启动或预热失败，请从托盘打开日志。",ToolTipIcon.Warning);
        } catch(Exception e){
            if(!exiting){dockerStartupLabel.Text="Docker：启动失败，请查看日志";dockerStartupLabel.ForeColor=Color.DarkOrange;try{File.AppendAllText(Path.Combine(config.Root,"runtime","tray","tray-errors.log"),e+Environment.NewLine);}catch{}}
        } finally {dockerStartupRunning=false;if(!exiting){UpdateControlButtons();nextProbe=DateTime.MinValue;RefreshStatus();}}
    }
    static bool IsGpu(ReaderService s){return s.ControlMode=="docker-compose" && (s.UsesGpu ?? (s.Id=="voice"||s.Id=="ocr"||s.Id=="asr"));}
    void ReadGpuState(){
        if(gpuLabel==null)return;
        try {
            string path=Path.Combine(config.Root,"runtime","tray","gpu-services.json");
            var state=File.Exists(path)?new JavaScriptSerializer().Deserialize<GpuState>(File.ReadAllText(path,Encoding.UTF8)):new GpuState();
            if(state==null||state.Version!=1||state.Entries==null||state.Phase==null)throw new InvalidDataException("Invalid GPU state");
            gpuState=state;gpuStateInvalid=false;
        } catch {gpuStateInvalid=true;}
    }
    void UpdateControlButtons(){
        bool running=gpuControlRunning||dockerStartupRunning;
        if(dockerStartupButton!=null)dockerStartupButton.Enabled=!running&&controlsRunning.Count==0;
        if(gpuReleaseButton!=null){
            gpuReleaseButton.Enabled=!running&&!gpuStateInvalid&&controlsRunning.Count==0;
            gpuRestoreButton.Enabled=gpuReleaseButton.Enabled&&gpuState.Paused;
            gpuReleaseMenu.Enabled=gpuReleaseButton.Enabled;gpuRestoreMenu.Enabled=gpuRestoreButton.Enabled;
        }
        if(actionButtons!=null)for(int i=0;i<actionButtons.Length;i++){
            var service=config.Services[i];
            bool held=IsGpu(service)&&(gpuStateInvalid||(gpuState.Paused&&gpuState.Entries.Any(e=>e.ServiceId==service.Id)));
            actionButtons[i].Enabled=!running&&!controlsRunning.Contains(service.Id)&&!held;
        }
    }
    async void ControlGpu(string action){
        if(exiting||gpuControlRunning||dockerStartupRunning||controlsRunning.Count>0||gpuStateInvalid)return;
        if(action=="restore"&&!gpuState.Paused)return;
        gpuControlRunning=true;UpdateControlButtons();
        gpuLabel.Text=action=="release"?"GPU：正在停止并释放显存…":"GPU：正在恢复服务…";
        gpuLabel.ForeColor=Color.DarkOrange;
        try {
            string ps=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"System32","WindowsPowerShell","v1.0","powershell.exe");
            string args="-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "+TrayProgram.Quote(Path.Combine(config.Root,"tools","gpu-services.ps1"))+" -Config "+TrayProgram.Quote(configPath)+" -Action "+action;
            int code=await Task.Run(()=>TrayProgram.Run(ps,args,config.Root,Path.Combine(config.Root,"runtime","tray","gpu-control")));
            if(!exiting)tray.ShowBalloonTip(4000,"阅读助手",code==0?(action=="release"?"GPU 容器已停止，显存已释放。":"GPU 容器已启动，模型正在预热。") : "GPU 操作未全部完成，可重试并查看托盘日志。",code==0?ToolTipIcon.Info:ToolTipIcon.Warning);
        } catch(Exception e){if(!exiting)MessageBox.Show(panel,e.Message,"GPU 操作未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
        finally {gpuControlRunning=false;if(!exiting){ReadGpuState();UpdateControlButtons();nextProbe=DateTime.MinValue;RefreshStatus();}}
    }
    void ShowPanel(){panel.Show();panel.WindowState=FormWindowState.Normal;panel.Activate();}
    void OpenLogs(ReaderService service){Directory.CreateDirectory(service.LogDirectory);Process.Start(new ProcessStartInfo("explorer.exe",TrayProgram.Quote(service.LogDirectory)){UseShellExecute=true});}
    async void RefreshStatus(){
        if(probing||exiting)return;probing=true;nextProbe=DateTime.Now.AddSeconds(15);
        try {
            var states=await Task.WhenAll(config.Services.Select(s=>Task.Run(()=>TrayProgram.Probe(s))));
            if(exiting)return;
            ReadGpuState();
            if(gpuState.Paused)for(int i=0;i<states.Length;i++)if(gpuState.Entries.Any(e=>e.ServiceId==config.Services[i].Id&&e.Stopped))states[i]="已停止 · 显存已释放";
            for(int i=0;i<states.Length;i++){labels[i].Text=states[i];labels[i].ForeColor=states[i]=="运行正常"?Color.SeaGreen:Color.DarkOrange;menuLabels[i].Text=config.Services[i].Name+" · "+states[i];}
            if(gpuLabel!=null&&!gpuControlRunning){
                if(gpuStateInvalid){gpuLabel.Text="GPU：状态读取失败，请查看日志";gpuLabel.ForeColor=Color.DarkOrange;}
                else if(gpuState.Phase.EndsWith("failed")){gpuLabel.Text="GPU：部分操作失败，可重试";gpuLabel.ForeColor=Color.DarkOrange;}
                else if(gpuState.Paused){gpuLabel.Text="GPU：已释放显存（"+gpuState.Entries.Count(e=>e.Stopped)+" 项）";gpuLabel.ForeColor=Color.SeaGreen;}
                else {int count=config.Services.Select((s,i)=>new{s,i}).Count(x=>IsGpu(x.s)&&states[x.i]=="运行正常");gpuLabel.Text="GPU："+count+" / "+config.Services.Count(IsGpu)+" 项服务就绪";gpuLabel.ForeColor=count==config.Services.Count(IsGpu)?Color.SeaGreen:Color.DarkOrange;}
            }
            UpdateControlButtons();
            tray.Text="阅读助手 · "+states.Count(s=>s=="运行正常")+"/"+states.Length+" 项服务就绪";
            TrayProgram.WriteJson(Path.Combine(config.Root,"runtime","tray","status.json"),new {checkedAt=DateTimeOffset.Now.ToString("o"),services=config.Services.Select((s,i)=>new {s.Id,s.Name,status=states[i]}).ToArray()});
        } catch(Exception e){try{File.AppendAllText(Path.Combine(config.Root,"runtime","tray","tray-errors.log"),e.Message+Environment.NewLine);}catch{}}
        finally {probing=false;}
    }
    async void Control(ReaderService service,Button button){
        if(!button.Enabled)return;controlsRunning.Add(service.Id);UpdateControlButtons();
        try {
            string ps=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"System32","WindowsPowerShell","v1.0","powershell.exe");
            string args="-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "+TrayProgram.Quote(Path.Combine(config.Root,"tools","tray-control.ps1"))+" -Config "+TrayProgram.Quote(configPath)+" -ServiceId "+TrayProgram.Quote(service.Id);
            int code=await Task.Run(()=>TrayProgram.Run(ps,args,config.Root,Path.Combine(config.Root,"runtime","tray",service.Id+"-control")));
            tray.ShowBalloonTip(3500,"阅读助手",code==0?service.Name+"：已提交启动请求。":service.Name+"：操作失败，请查看日志。",code==0?ToolTipIcon.Info:ToolTipIcon.Warning);
        } catch(Exception e){MessageBox.Show(panel,e.Message,"服务操作未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
        finally {controlsRunning.Remove(service.Id);if(!exiting){UpdateControlButtons();nextProbe=DateTime.MinValue;RefreshStatus();}}
    }
    protected override void ExitThreadCore(){exiting=true;timer.Stop();timer.Dispose();tray.Visible=false;tray.Dispose();panel.Dispose();icon.Dispose();base.ExitThreadCore();}
}
