#!/usr/bin/env python3
"""Host-only front end. The HTTPS service never accepts these operator routes."""
import os,sys,http.client,errno,fcntl,json,shlex,socket,stat,select,subprocess,time,re,unicodedata
from pathlib import Path
from datetime import datetime
APP=Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP / 'scripts'))
import selfhost
from selfhost import ui, host_ui, host_label
BASE=selfhost.ROOT
SOCK=BASE/"control.sock"
def url():
    return selfhost.address(selfhost.read())
def safe(v):
    return ''.join(c for c in str(v) if c=='\n' or not unicodedata.category(c).startswith('C'))
def one_line(v):
    return ' '.join(safe(v).splitlines())
class Local(http.client.HTTPConnection):
    def connect(self):
        selfhost.private(BASE, stat.S_ISDIR)
        s=SOCK.lstat()
        if not stat.S_ISSOCK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077:raise OSError("permissions")
        self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout);self.sock.connect(str(SOCK))
def api(path="/state",**data):
    return request(path,data,5 if path.startswith('/shutdown/') else 185)
def request(path,data,limit):
    c=Local('pocket.local',timeout=limit)
    try:
        c.request("GET" if path=="/state" else "POST",path,body=None if path=="/state" else json.dumps(data))
        r=c.getresponse()
        d=json.loads(r.read(3000000))
        if path.startswith('/shutdown/') and not isinstance(d,dict):raise ValueError("local")
        if r.status!=200:raise ValueError(d.get("error","local") if isinstance(d,dict) else "local")
        return d
    finally:c.close()
LABEL=r'[\w .-]{1,32}'
def known_device(ident):
    return any(x["id"]==ident for x in api().get("devices",[]))
def authorize(code="",add=False,label=""):
    state=api()
    if not state["pending"]:
        print(ui("当前没有待核对的申请。请用手机 Safari 打开 ", "No pending request. In Safari on your phone, open ")+url())
        selfhost.phone_steps()
        if state["enrolled"]:print(ui("已有受信设备。新设备登录后，也可以在已配对的设备上点「允许」。", "You already have a trusted device. After a new device signs in, you can also tap Allow on a paired one."))
        return
    if not code:
        print(ui("请输入新设备屏幕的 8 位编号。邮箱验证码只填写在 Cloudflare 登录页。", "Enter the eight characters on the new device. Use email PINs only on the Access sign-in page."))
        if state["enrolled"] and not add:
            choice=input(ui("回车保留原设备并添加新设备，输入 replace 才会撤销全部旧设备 › ", "Press Return to add and keep other devices. Type replace to revoke all earlier devices › ")).strip()
            if choice not in ("","replace"):raise ValueError(ui("已取消绑定", "Pairing canceled"))
            add=choice!="replace"
        if add and not label:
            label=input(ui("为新设备取名，如 iPad（可留空） › ", "Device name, e.g. iPad (optional) › ")).strip()
        code=input(ui("编号 › ", "Device code › "))
    code=code.replace(" ","").replace("-","").strip().upper()
    if not re.fullmatch('[0-9A-F]{8}',code) or code!=state['pending']:
        print(ui("设备编号不一致，未绑定。", "Device code mismatch. Nothing paired."));sys.exit(2)
    if add and "devices" not in state:raise ValueError(host_ui("请先更新 Mac 服务，保留原设备。", "Update the service on your Mac first to keep your paired devices."))
    if add and len(state["devices"])>=4:raise ValueError(ui("最多四台设备，请先从 devices 列表撤销不再使用的设备。", "Four devices already paired. Use devices and revoke an unused one first."))
    if label and not re.fullmatch(LABEL,label):raise ValueError(ui("请使用 1 到 32 位简短设备名。", "Use a device name of 1–32 characters."))
    api("/approve",code=code,add=add,**({"label":label} if label else {}))
    print(ui("已绑定。回到手机输入 /lab 测试收发，或输入 /notify 开启通知并发送测试通知。", "Paired. Try /lab on your phone, or use /notify to enable alerts and send a test."))
def resolve(state,selector):
    items=[x for x in state["live"] if selector in (x['short'],x['id'])]
    if len(items)!=1:raise ValueError(ui("找不到这条在线会话", "Live session not found"))
    return items[0]
def version():
    return "OMP Pocket "+json.loads((APP/"package.json").read_text())["version"]
def show_skills(keyword):
    # The control socket is shared with older hosts. Localize only its own
    # field labels. Skill names, executable names and paths stay unchanged.
    text = safe(api("/skills", filter=keyword)["text"])
    heading = text.partition("\n")[0]
    if selfhost.LANGUAGE == "en" and heading in {name + " · OMP 默认配置" for name in ("Mac", "Linux", "WSL2")}:
        host = heading.partition(" · ")[0]
        rows = []
        for row in text.splitlines():
            if row.startswith("技能 "):
                row = "Skills " + row[3:].replace(" · /skills 查看", " · /skills")
            elif row.startswith("用法  /skill ") and row.endswith(" 任务"):
                row = "Usage  /skill " + row[len("用法  /skill "):-3] + " task"
            else:
                row = {
                    heading: host + " · OMP defaults",
                    "OMP 只列出了会话命令，未标明技能或 MCP 服务。":
                        "OMP listed session commands without identifying skills or MCP services.",
                    "未发现匹配。试试 /skills 查看全部技能。": "No matches. Use /skills to list all skills.",
                    "按当前会话权限执行，项目设置和服务登录可能不同。":
                        "Session permissions apply. Project settings and service access may vary.",
                }.get(row, row)
            rows.append(row)
        text = "\n".join(rows)
    print(text)


def status(st):
    print(version()+"  ·  "+url())
    if 'connector' in st: print(ui("连接器    ", "Connector    ")+{'private':ui("内网 HTTPS","Private HTTPS"),'registered':ui('已注册', "Registered"),'starting':ui('连接中', "Connecting"),'stopped':ui('已退出', "Stopped")}[st['connector']])
    print(ui("设备信任  ", "Trust        ")+(ui("已绑定", "Paired") if st["enrolled"] else ui("未绑定", "Unpaired"))+ui("   当前连接  ", "   Connections  ")+(ui("已配对", "Paired") if st['paired'] else ui("等待手机", "Waiting")))
    if "nativeNew" in st:print(host_ui("手机新建  ", "New sessions  ")+(host_ui("Mac 原生   单独隔离用 /isolated", "Native Mac   Use /isolated for a separate workspace") if st["nativeNew"] else host_ui("隔离工作区", "Isolated workspace")))
    if note:=selfhost.bun_note(st.get("bun")):print(note)
    if note:=selfhost.restart_note(BASE):print(note)
    if "keepAwake" in st:print(ui("长任务保活  ", "Keep awake   ")+(ui("生效中", "Active") if st.get("awake") else ui("待命", "Standby") if st["keepAwake"] else ui("关闭", "Off"))+ui("   手机 /health 可调整", "   Change with /health on your phone"))
    if st["pending"]:print(ui("有新设备申请。运行 ./omp-pocket pair 核对。", "New device request. Verify with ./omp-pocket pair."))
    if st.get("devices"):print(ui("已信任    ", "Trusted    ")+str(len(st["devices"]))+"/4    ./omp-pocket devices")
    share = st.get('sharing')
    if isinstance(share, dict):
        state = share.get("stage")
        if state in ("idle","checking","ready","welcoming","lsof","owner","registry","missing","changed","relay","link","timeout"):
            print(ui("会话接入  仅主动分享", "Access  Shared sessions only") + " · " + state +
                  ui("  已接入 ", "  connected ") + str(int(share['connected'])) +
                  ui("  等待 ", "  pending ") + str(int(share['pending'])))
            if state == "lsof":
                print(ui("请运行 ./omp-pocket doctor 检查 lsof。", "Run ./omp-pocket doctor to check lsof."))
            elif share["pending"]:
                print(ui("正在自动重试。核对 OMP 与 Pocket 的系统用户和中继地址。", "Retrying. Check the OS account and relay address used by both apps."))
            print(ui("手机 /attach 可查看分享状态。请保留下方完整地址。", "Use /attach on the phone for status. Keep the full address below."))
    print(ui("\n旧窗口手动接入     /collab ", "\nAttach existing window  /collab ")+st['relay'])
    print(ui("只读分享             /collab view ", "Share read-only         /collab view ")+st['relay'])
    print(ui("结束分享             /collab stop", "Stop sharing            /collab stop"))
    print(ui("\n  编号       来源      状态   会话", "\n  ID          Source     State  Session"))
    for x in st['live']:
        mode={'workspace':'Pocket','lab':'LAB','share':host_label()}.get(x['kind'],host_label())
        print("  "+str(x['short'])+"   "+mode.ljust(8)+"  "+(ui("忙  ", "Busy ") if x['busy'] else ui("就绪", "Ready"))+"   "+safe(x['alias']))
    for x in st['archive']:
        if not x['active']:print("  "+x['short']+ui("   Pocket    已存   ", "   Pocket    Saved  ")+safe(x['alias']))
    if not st['live'] and not st['archive']:print(host_ui("  手机用 /new 新建，或 /attach 查看分享方式。", "  Use /new to start or /attach to share from Mac."))
def print_row(r):
    ts=datetime.fromtimestamp(r['at']/1000).strftime('%H:%M')
    role={'phone':'you','mac':'mac','assistant':'omp','tool':'  ↳','command':'  ❯','output':'  ·','error':'  !'}.get(r['role'],'   ')
    print(ts+'  '+role+'  '+safe(r['text']).replace('\n','\n            '),flush=True)
def terminal(selector):
    s=api(); x=resolve(s,selector)
    print("\n"+safe(x["alias"])+" · "+x["short"]+ui("    :q 退出观看，不结束会话", "    :q Leave this view and keep the session running"),flush=True)
    if x['kind']=="workspace":print(ui("直接输入文字可续聊。/session  /usage  /tools  /stop  /ls", "Type to continue. /session  /usage  /tools  /stop  /ls"))
    else:print(host_ui("此窗口只查看输出，控制请使用原 Mac 终端或手机。", "View only. Control the session on your Mac or phone."))
    seen=set()
    while True:
        v=api('/view',id=x['id'])
        for r in v["rows"]:
            if r['id'] not in seen:print_row(r);seen.add(r['id'])
        if select.select([sys.stdin],[],[],.55)[0]:
            line=sys.stdin.readline()
            if not line or line.strip()==':q':return
            if not line.strip():continue
            try:
                if x['kind']!="workspace":print(ui("只读查看", "Read only"));continue
                if line.startswith('/'):
                    if line.strip() in ['/new','/resume','/lab','/attach','/close']:print(ui("请用手机或管理菜单切换会话。", "Switch sessions on your phone or in the management menu."));continue
                    api('/command',id=x['id'],line=line.strip())
                else:api('/input',id=x['id'],text=line.rstrip('\n'))
            except ValueError as e:print(ui("操作未执行", "Action not performed"),safe(e))
class StopBusy(ValueError):
    pass

def stop_request(action,**data):
    try:
        return api('/shutdown/'+action,**data)
    except ValueError as error:
        if str(error)=="busy":
            raise StopBusy(selfhost.still_busy()) from None
        raise

def menu_stop():
    # Never pass an extra flag to an older "stop" command. Both the CLI and
    # the running host must understand this guarded operator action.
    check=stop_request("check")
    selfhost.private(BASE/"pocket.sock",stat.S_ISSOCK)
    instance=check.get("instance")
    if not isinstance(instance,str) or not instance or check.get("managed") is not True:
        raise ValueError("local")
    accepted=False
    def checked(path,*,confirm):
        nonlocal accepted
        if path!="/shutdown" or confirm is not True:raise ValueError("local")
        reply=stop_request("checked",confirm=True,instance=instance)
        if reply.get("ok") is not True:raise ValueError("local")
        accepted=True
    result=selfhost.manage("stop",checked)
    return result if accepted else 1

def manual(action):
    return selfhost.manage(action,api)
def mac_panes(selector=''):
    """Attach only to OMP processes launched by this user's history picker."""
    mux=Path(selfhost.tool('tmux'))
    sock=Path.home()/'.local/share/omp-pocket/mac.tmux.sock'
    if not sock.exists():
        print(host_ui("暂无由手机恢复的 Mac 窗口。", "No Mac windows resumed from your phone."))
        return 0
    meta=sock.lstat()
    if not stat.S_ISSOCK(meta.st_mode) or meta.st_uid!=os.getuid():raise ValueError(ui("本机连接状态异常", "Unexpected local connection status"))
    base=[str(mux),'-S',str(sock)]
    found=subprocess.run([*base,'list-sessions','-F','#{session_name}'],capture_output=True,text=True,timeout=3)
    panes=[n for n in found.stdout.splitlines() if re.fullmatch(r'mac-[0-9a-f-]{36}',n)]
    if not panes:
        print(host_ui('暂无由手机恢复的 Mac 窗口。', "No Mac windows resumed from your phone."))
        return 0
    if not selector:
        for n in panes:print('  ./omp-pocket mac '+n[4:17])
        print(ui('用上方命令进入原窗口，按 Ctrl+B 再按 D 退出查看。', "Use a command above to attach. Press Ctrl+B, then D to detach."))
        return 0
    selector=selector.replace('-','')
    if not re.fullmatch('[0-9a-f]{8,32}',selector):raise ValueError(host_ui("请输入 Mac 会话编号", "Enter the Mac session ID"))
    exact=[n for n in panes if n[4:].replace('-','').startswith(selector)]
    if len(exact)!=1:raise ValueError(ui("编号找不到或不唯一。运行 ./omp-pocket mac 查看列表。", "No unique match. Run ./omp-pocket mac to list sessions."))
    if not sys.stdin.isatty():raise ValueError(host_ui("请在 Mac 终端打开", "Open this in Terminal on your Mac"))
    return subprocess.call([*base,'attach-session','-t','='+exact[0]])
def native_mode(action):
    selfhost.private(BASE,stat.S_ISDIR)
    marker=BASE/'native-new.enabled'
    if action not in ('on','off','status'):raise ValueError(ui("使用 ./omp-pocket native on、off 或 status", "Use ./omp-pocket native on, off or status"))
    available=selfhost.read()['discoverMac']
    if os.path.lexists(marker):
        selfhost.private(marker)
        if marker.stat().st_size:raise ValueError(ui("原生模式配置异常", "Invalid native mode settings"))
    if action=='on':
        if not available:raise ValueError(host_ui("请在 Mac 设置中先允许列出 Mac 会话。", "First enable Mac session discovery in setup."))
        if not marker.exists():
            with marker.open('xb'):pass
    if action=='off' and marker.exists():marker.unlink()
    if available and marker.exists():
        print(host_ui("手机 /new 和 ＋ 运行原生 OMP，可使用本机文件、工具和已登录服务。权限沿用 Mac。", "On your phone, /new and + start native OMP with Mac permissions, files, tools and signed-in services."))
        print(ui("仅需隔离工作区时，请用 /isolated。", "Use /isolated for a separate workspace."))
    else:
        print(ui("手机 /new 和 ＋ 仅新建隔离工作区。", "On your phone, /new and + start isolated workspaces only."))
    if action!='status':print(ui("刷新手机页面后生效。已有会话不变。", "Reload on the phone to apply. Existing sessions are unchanged."))
    return 0
def service_part(name):
    """What the running service says under this name. None: no service runs. Empty: it does not know of it yet."""
    try:
        state=request("/state",{},5)
    except (FileNotFoundError,ConnectionRefusedError):
        return None
    said=state.get(name) if isinstance(state,dict) else None
    return said if isinstance(said,dict) else {}
def codex_state():
    return service_part("codex")
def codex_folder():
    """The folder of Codex for this shell, spelled as the disk spells it and without a link on the way. What own() in
    src/codex.ts would refuse is refused here, with a sentence that says what to do."""
    given=os.environ.get("CODEX_HOME")
    path=str(given or selfhost.HOME/".codex")
    check=ui("请核对 CODEX_HOME，", "Check CODEX_HOME, then")
    clear=check if given else ui("请先把它移走，打开一次 Codex，", "Move it away and open Codex once, then")
    try:
        real=os.path.realpath(path,strict=True)
        folder=os.open(real,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    except FileNotFoundError:
        raise ValueError(ui(f"找不到 {path}。", f"{path} is missing. ")+(check if given else ui("请先打开一次 Codex，", "Open Codex once, then"))) from None
    except NotADirectoryError:
        raise ValueError(ui(f"{path} 不是文件夹。", f"{path} is not a folder. ")+clear) from None
    except OSError as e:
        # A name that is too long, or a link that leads to itself. No rights would help.
        fix=clear if e.errno in (errno.ENAMETOOLONG,errno.ELOOP) else ui("请核对它的权限，", "Check its permissions, then")
        raise ValueError(ui(f"打不开 {path}（{e.strerror}）。", f"{path} cannot be opened ({e.strerror}). ")+fix) from None
    try:
        s=os.fstat(folder)
        # On a Mac capitals and accents may differ from what was typed. Only the system knows how the disk has them.
        if hasattr(fcntl,"F_GETPATH"):
            real=os.fsdecode(fcntl.fcntl(folder,fcntl.F_GETPATH,bytes(1024)).split(b"\0")[0])
    finally:
        os.close(folder)
    if s.st_uid!=os.getuid():
        raise ValueError(ui(f"{real} 不属于当前用户。请改用属于自己的 Codex 文件夹，", f"{real} belongs to another user. Use a Codex folder of your own, then"))
    if s.st_mode&0o022:
        if one_line(real)!=real:
            # A command made of what can be shown would name another folder.
            raise ValueError(ui(f"{real} 允许别人写入，路径里还有显示不出来的字符。请去掉别人的写入权限，", f"{real} can be changed by others, and its path has characters that cannot be shown. Take the right to write away from others, then"))
        fix="chmod go-w "+shlex.quote(real)
        raise ValueError(ui(f"{real} 允许别人写入。请执行 {fix}，", f"{real} can be changed by others. Run {fix}, then"))
    if not os.access(real,os.X_OK):
        # Its names can be read and none of its files. "On" would only lead back to here.
        raise ValueError(ui(f"打不开 {real} 里的文件。请核对它的权限，", f"The files in {real} cannot be opened. Check its permissions, then"))
    return real
def codex_elsewhere(home):
    """What to say when Codex, started from this shell, keeps its records neither in its folder nor in this one, which is
    read. Nothing when it does. Old records may still lie here: Pocket would read those and never show a new reply."""
    given=os.environ.get("CODEX_SQLITE_HOME","").strip()
    def there(folder):
        # By name for one that is gone, and as the disk has it for capitals and accents.
        return os.path.realpath(given)==os.path.realpath(folder) or os.path.exists(given) and os.path.exists(folder) and os.path.samefile(given,folder)
    if not given or there(home) or there(os.environ.get("CODEX_HOME") or selfhost.HOME/".codex"):return ""
    return ui("这个终端设置了 CODEX_SQLITE_HOME，Codex 的记录不在它的文件夹里，这一版 Pocket 读不到。",
              "CODEX_SQLITE_HOME is set in this shell, so Codex keeps its records outside its folder, and this version of Pocket cannot read them.")
def codex_file(home):
    """Exactly what marked() in src/codex.ts takes."""
    if re.search(r"[\x00-\x1f\x7f\ud800-\udfff]",home):
        raise ValueError(ui("Codex 文件夹的路径里有换行一类的字符，Pocket 不能用。请给文件夹改名，", "The path of the Codex folder has a line break or another character that Pocket cannot use. Rename the folder, then"))
    data=json.dumps({"home":home},ensure_ascii=False).encode()
    if len(data)>4096:
        raise ValueError(ui("Codex 文件夹的路径太长，Pocket 不能用。请把它放到短一些的路径，", "The path of the Codex folder is too long for Pocket. Move it to a shorter path, then"))
    return data
def codex_mode(args):
    if args not in ([],['on'],['off'],['status']):raise ValueError(ui("使用 ./omp-pocket codex on、off 或 status", "Use ./omp-pocket codex on, off or status"))
    action=args[0] if args else 'status'
    if action=='status':return codex_status()
    selfhost.private(BASE,stat.S_ISDIR)
    marker=BASE/selfhost.CODEX_MARKER
    try:
        if marker.is_dir() and not marker.is_symlink():
            raise ValueError(ui(f"{marker} 是一个文件夹。请先把它移走，", f"{marker} is a folder. Move it away, then"))
        if action=='on':
            home=codex_folder()
            if away:=codex_elsewhere(home):
                # Not "run it again": that would not help.
                print(ui("没有改动。", "Nothing was changed. ")+away);return 1
            # Its time says since when Codex is read, and what ended before that is old. So the same folder once more
            # leaves the file alone. Else a new one takes the place of whatever is there. A link there is not followed.
            if selfhost.codex_marker(BASE)!=(True,home):selfhost.replace(marker,codex_file(home))
    except ValueError as e:
        # Not through main(), which cuts an error at 200 characters: a path and a command have to stay whole.
        print(ui("没有改动。", "Nothing was changed. ")+one_line(e)+ui("再执行 ", " run ")+"./omp-pocket codex "+action+ui("。", " again."));return 1
    if action=='off':
        if not os.path.lexists(marker):print(ui("读 Codex 本来就没有打开。", "Reading Codex was not switched on."));return 0
        marker.unlink()
        print(ui("已关闭。Codex 的会话半分钟内从列表里消失，不用重启。", "Off. The Codex sessions leave the lists within half a minute, no restart needed."));return 0
    print(ui("已打开。Pocket 会读这个文件夹：", "On. Pocket reads this folder: ")+safe(home))
    print(ui("会读：会话的短名字、状态、有没有排着的消息、最后那条回复，和它写完的时间。", "It reads the short name of a session, its state, whether a message is queued, its last reply and when that was finished."))
    print(ui("不读：会话的文件路径、所在文件夹和对话历史。Codex 文件夹里的东西一概不改。", "It never reads the file path of a session, the folder it works in or its history, and it never changes anything in the Codex folder."))
    # The rule of Brief.unless, see secret() in src/codex.ts.
    print(ui("例外：回复里有数字时，会在本机看一眼这一轮里前面的话，只为了不露出密码一类的内容，不保存，也不发出去。",
             "One exception: when a reply has digits in it, Pocket looks at what was said before it in the same turn, only to keep passwords and the like out of sight. That is not kept and not sent."))
    print(ui("已配对的设备会显示这些会话的名字、状态、回复的开头和里面的问题；你允许的另一台电脑的工作台也会。",
             "Paired devices show the name and the state of these sessions, the start of the reply and a question in it, and so does the Home of another computer that you have allowed."))
    print(ui("运行中的服务半分钟内就会发现，不用重启。查看用 ./omp-pocket codex，关闭用 ./omp-pocket codex off。",
             "A running service notices within half a minute, no restart needed. See ./omp-pocket codex, and switch it off with ./omp-pocket codex off."))
    return 0
def codex_status():
    said=codex_state()
    on,home=(said.get("on") is True,said.get("home")) if said else selfhost.codex_marker()
    if said is None:print(ui("Pocket 服务没有运行。启动用 ./omp-pocket start。", "The Pocket service is not running. Start it with ./omp-pocket start."))
    elif not said:print(ui("正在运行的服务还不会读 Codex。请重启 Pocket，还是这样就用 ./omp-pocket update 更新。", "The running service does not read Codex yet. Restart Pocket. If that does not help, update it with ./omp-pocket update."))
    print(ui("读 Codex  ", "Codex     ")+(ui("已打开", "On") if on else ui("没有打开。要打开就执行 ", "Off. Switch it on with ")+"./omp-pocket codex on"))
    if not on:return 0
    if home:print(ui("文件夹    ", "Folder    ")+safe(home))
    else:said=said or {"reason":"marker"}
    label=ui("状态      ", "Status    ")
    if said is None:print(label+ui("服务启动后才能看到", "Shown once the service runs"))
    elif said and said.get("readable") is not True:
        # No number of sessions here: it would look as if nobody waited.
        why=said.get("reason")
        print(label+ui("读不了", "Cannot be read")+(ui("：", ": ")+safe(selfhost.reason_words("codex",str(why))) if why else ""))
    elif said:
        print(label+ui("可以读", "Can be read"))
        waiting,unseen=said.get("waiting"),said.get("unseen")
        if type(waiting) is not int or type(unseen) is not int:
            # Switched on a moment ago, and the service has not looked yet. That is not "nobody waits".
            words=ui("还没读完，过半分钟再看", "Not known yet, look again in half a minute")
        else:
            waiting=max(waiting,unseen)  # The list ends at twelve, the other number has no end.
            words=ui(f"{waiting} 个会话，{unseen} 个还没看过", f"{waiting} session{'' if waiting==1 else 's'}, {unseen} not seen yet") if waiting else ui("没有", "None")
        print(ui("在等你    ", "Waiting   ")+words)
    if home and (away:=codex_elsewhere(home)):print(away)
    return 0
def remind_rule(minutes):
    return ui(f"写完 {minutes} 分钟还没看过的回复，在这台 Mac 上提醒一次，不响",
              f"A reply that you have not seen {minutes} minutes after it was finished is shown once on this Mac, without a sound")
def remind_older():
    return ui("正在运行的服务还不会提醒。请重启 Pocket，还是这样就用 ./omp-pocket update 更新。",
              "The running service does not remind of anything yet. Restart Pocket. If that does not help, update it with ./omp-pocket update.")
def remind_shown(menu,on):
    """The line about system notifications, by what the service knows of the menu bar app. Nothing when it does not say."""
    if not isinstance(menu,str):return ""
    words={
        "allowed":ui("已允许", "Allowed"),
        # The menu bar app says this of both: with no alert style nothing is shown, although notifications are allowed.
        "denied":ui("系统设置里没有放行，或者提醒样式选了「无」", "Not allowed in System Settings, or the alert style there is “None”"),
        "unknown":ui("还没有问过你", "You have not been asked yet"),
        "old":ui("菜单栏程序是旧的，不会提醒。请更新它，见 docs/RESTORE.md", "The menu bar app is too old to show any. Update it, see docs/INSTALL.en.md"),
        # Not "it is not running": it asks every 20 seconds, so a service that has just started has not heard of it yet.
        "none":ui("还没有收到菜单栏程序的消息，没有它不会提醒。Pocket 刚启动的话，过半分钟再看。没开就打开它，没装过的见 docs/RESTORE.md", "Nothing heard from the menu bar app yet, and none is shown without it. If Pocket has just started, look again in half a minute. Otherwise open the app, or see docs/INSTALL.en.md to install it"),
    }.get(menu) or one_line(menu)  # Of a later version. The word says more than nothing.
    if on and menu in ("denied","unknown"):
        # The menu has this entry while reminders are on, and not otherwise.
        words+=ui("，所以看不到。点菜单栏的 OMP 图标，选「开启系统通知…」", ", so you will not see any. Click the OMP icon in the menu bar and choose “Turn on notifications…”")
    return ui("系统通知  ", "Notifications  ")+words
def remind_owner(owner,menu):
    """The line about where the owner is, which decides whether his phone rings. Nothing when the service does not say."""
    if not isinstance(owner,str):return ""
    words={
        "here":ui("算你在这台 Mac 前。菜单里列出的会话，写完手机先不响，你走开时还没看过的再响", "You count as at this Mac. A finished reply in a session that the menu lists rings your phone once you leave, unless you have seen it by then"),
        # For some minutes at most. Alerts rest meanwhile, so "as usual" would be untrue.
        "unknown":ui("还不确定你在不在这台 Mac 前（Pocket 刚启动，或电脑刚唤醒）。这期间菜单里列出的会话写完，手机先不响", "It is not certain yet whether you are at this Mac (Pocket has just started, or the computer has just woken up). Meanwhile a finished reply in a session that the menu lists does not ring your phone yet"),
        # Without an app that tells of the owner "you are not there" would be a guess.
        "away":ui("没有菜单栏程序告诉 Pocket 你在不在，手机照常提醒", "No menu bar app tells Pocket whether you are there. Your phone is alerted as usual") if menu in ("old","none")
            else ui("不算你在这台 Mac 前，手机照常提醒", "You do not count as at this Mac. Your phone is alerted as usual"),
    }.get(owner) or one_line(owner)  # As in remind_shown().
    return ui("现在      ", "Now            ")+words
def remind_status():
    label=ui("提醒      ", "Reminders      ")
    said=service_part("remind")
    if said is None:
        print(ui("Pocket 服务没有运行。启动用 ./omp-pocket start。", "The Pocket service is not running. Start it with ./omp-pocket start."))
        print(label+ui("服务启动后才能看到", "Shown once the service runs"));return 0
    if not said:print(remind_older());return 0
    minutes,menu=said.get("minutes"),said.get("menu")
    on=type(minutes) is int and minutes>0
    # Only null says that they are off. A line that is missing does not.
    print(label+(ui("已打开。", "On. ")+remind_rule(minutes) if on
                 else ui("已关闭。要打开就执行 ", "Off. Switch them on with ")+"./omp-pocket remind 15" if minutes is None and "minutes" in said
                 else ui("看不懂服务的回答，请更新 Pocket", "The answer of the service makes no sense here. Update Pocket")))
    for line in (remind_shown(menu,on),remind_owner(said.get("owner"),menu)):
        if line:print(line)
    return 0
def remind_mode(args):
    look=args in ([],['status'])
    if selfhost.SYSTEM!="darwin":
        # Whatever was asked for. Only the app that this system does not have could show one, so the service is left alone.
        print(ui(f"没有可以设的。这种提醒由 Mac 的菜单栏程序显示，这台电脑是 {host_label()}。手机上的提醒和它无关，照常发。",
                 f"There is nothing to set. These reminders are shown by the menu bar app of a Mac, and this computer runs {host_label()}. Alerts on your phone do not depend on them."))
        return 0 if look else 1
    if look:return remind_status()
    word=args[0] if len(args)==1 else ''
    if word!='off' and not (re.fullmatch('[1-9][0-9]{0,2}',word) and 5<=int(word)<=120):
        raise ValueError(ui("使用 ./omp-pocket remind status 查看，remind off 关闭，remind 15 设为 15 分钟（5 到 120 的整数）",
                            "Use ./omp-pocket remind status to look, remind off to switch off, or remind 15 for 15 minutes (a whole number from 5 to 120)"))
    minutes=None if word=='off' else int(word)
    selfhost.private(BASE,stat.S_ISDIR)  # Its own sentence. What is caught below are the words of the service.
    command="./omp-pocket remind "+word
    kept=ui("没有改动。", "Nothing was changed. ")
    unsure=ui("没有收到服务的确认，不知道改成了没有。用 ./omp-pocket remind 看一下。", "The service did not confirm it, so it is not known whether anything was changed. See ./omp-pocket remind.")
    # Each answer is printed here and not through main(), which cuts an error at 200 characters.
    try:
        said=request("/remind",{"minutes":minutes},5)
    except (FileNotFoundError,ConnectionRefusedError):
        print(kept+ui(f"Pocket 服务没有运行。启动用 ./omp-pocket start，再执行 {command}。", f"The Pocket service is not running. Start it with ./omp-pocket start, then run {command} again."));return 1
    except (http.client.HTTPException,socket.timeout,ConnectionError,json.JSONDecodeError,UnicodeDecodeError):
        # It was asked, and what it did is not known. Other trouble with the socket comes before the question: see main().
        print(unsure);return 1
    except ValueError as e:
        code=str(e)
        # Only these three are said before anything is changed.
        if code=="closed":print(kept+remind_older())
        elif code=="busy":print(kept+ui(f"Pocket 正在停止。停下以后用 ./omp-pocket start 启动，再执行 {command}。", f"Pocket is stopping. Once it has stopped, start it with ./omp-pocket start, then run {command} again."))
        elif code=="minutes":print(kept+ui("服务没有接受这个数。请更新 Pocket。", "The service did not accept this number. Update Pocket."))
        else:print(unsure)  # "refused" is what the socket answers when anything fails on the way, also after the change.
        return 1
    # It answers what holds now. A missing answer is not "off".
    if not isinstance(said,dict) or said.get("minutes",0)!=minutes:
        print(unsure);return 1
    if minutes is None:
        print(ui("已关闭，这台 Mac 上不再提醒。手机不受影响，你走开时还没看过的照常响。",
                 "Off. This Mac no longer reminds you. Your phone is not affected: what you have not seen still rings there once you leave."));return 0
    print(ui(f"已设为 {minutes} 分钟。", f"Set to {minutes} minutes. ")+remind_rule(minutes)+ui("。改之前就等过了这个时间的不补", ". What had waited longer than that before the change is not shown"))
    # Set, and still nothing to see when the system or the menu bar app is not ready for it. That is worth a line.
    try:line=remind_shown((service_part("remind") or {}).get("menu"),True)
    except (OSError,ValueError,http.client.HTTPException):line=""
    if line:print(line)
    return 0
def project_menu(args):
    import argparse
    parser = argparse.ArgumentParser(prog="./omp-pocket project",
        description=host_ui("在这台 Mac 管理手机可选的原生 OMP 工作目录。", "Manage native OMP folders available to your phone."))
    actions = parser.add_subparsers(dest="action")
    view = actions.add_parser("list", help=ui("查看已登记目录", "List registered folders"))
    new = actions.add_parser("add", help=ui("登记项目，已有项目会更新设置", "Register or update a project"))
    new.add_argument("folder")
    new.add_argument("--name", default="", help=ui("手机显示的名称", "Name displayed on your phone"))
    new.add_argument("--model", default="", help=ui("本机 OMP 模型名，默认沿用 OMP", "Local model name. Defaults to OMP settings"))
    new.add_argument("--thinking", default="", choices=[
        "off","minimal","low","medium","high","xhigh","max","persistent","auto"])
    new.add_argument("--skill", dest="skills", action="append", default=[],
                     help=ui("列到项目常用技能中，可重复填写，不会自动执行", "Add a favorite skill. Repeat as needed. Never auto-runs"))
    new.add_argument("--new-only", action="store_true", help=ui("保留已有项目及其设置", "Keep an existing project and its settings"))
    remove = actions.add_parser("remove", help=ui("移除新建入口，保留文件和会话", "Remove a shortcut and keep files and sessions"))
    remove.add_argument("name")
    for action in (view, new, remove):
        action.add_argument("--json", action="store_true", help=host_ui("仅在本机输出清单，含完整路径", "Show full local paths on this Mac only"))
    opts = parser.parse_args(args)
    op = opts.action or "list"
    change = {"action": op}
    if op == "add":
        # abspath removes . and .. without resolving a symlink into a grant.
        change.update(root=os.path.abspath(os.path.expanduser(opts.folder)),
                      name=opts.name,model=opts.model,thinking=opts.thinking,
                      skills=opts.skills,newOnly=opts.new_only)
    elif op == "remove":
        change.update(name=opts.name)
    try:
        result = api("/projects",**change)
    except ValueError as e:
        fix = ""
        if selfhost.SYSTEM == "linux":
            # Only add sends a root. A Windows drive mounts without metadata by default, so chmod would not help there.
            drive = re.match(r"/mnt/[A-Za-z](/|$)", change.get("root", ""))
            fix = (ui("Windows 盘（/mnt/盘符）上的目录过不了检查，请放到 Linux 文件系统。", " Move the folder off the Windows drive (/mnt/...) into the Linux filesystem.")
                   if drive else ui("组或他人可写时，可执行 chmod go-w <目录>。", " To remove group and public write access, use chmod go-w <folder>."))
        message = {
            "projectPath": ui("请选自己拥有且其他用户不可写的项目目录，不能用链接、主目录或磁盘根目录。", "Choose a folder you own that others can’t write to. Avoid links, home and root folders.") + fix,
            "conflict": ui("项目名重复，请改用其他名称。", "Choose a different project name."),
            "projects": ui("项目清单不可读取，请核对文件和权限。", "Cannot read projects. Check the file and permissions."),
            "projectSettings": ui("请核对名称、模型、推理等级和技能名。", "Check the name, model, reasoning level and skills."),
            "projectChanged": ui("找不到这个项目，请刷新清单后再试。", "Project not found. Refresh and try again."),
            "projectExists": ui("该项目已登记，原有设置保留。要改设置，请使用 project add 命令。", "Already registered. Settings unchanged. Use project add to edit."),
            "limit": ui("项目清单已满。", "Project limit reached.")
        }.get(str(e), ui("请核对 Pocket 服务是否为 1.2.0 或更新版本。", "Check that Pocket is version 1.2.0 or later."))
        raise ValueError(message) from None
    if getattr(opts,"json",False):
        print(json.dumps(result,ensure_ascii=False))
        return 0
    if not result.get("enabled"):
        print(ui("当前未启用原生新建，手机不会显示项目入口。", "Enable native creation to see projects on your phone."))
    projects = result.get("projects",[])
    if not projects:
        print(ui("尚无目录。运行 ./omp-pocket project add ~/你的项目", "No folders yet. Run ./omp-pocket project add /path/to/project"))
    for p in projects:
        print(safe(p["name"]), "·", ui("可用", "Ready") if p.get("available") else ui("目录已变化", "Folder changed"), "·", safe(p["root"]))
        details = [p.get("model"),p.get("thinking"),*p.get("skills",[])]
        if any(details):
            print("  "+" · ".join(safe(x) for x in details if x))
    return 0

def main():
    args=sys.argv[1:];op=args[0] if args else 'status'
    os.umask(0o077)
    new=selfhost.replaced()
    if new and op not in ("version","--version","-v"):
        there=selfhost.enter(new)
        print(ui(f"这是换下来的旧程序。先运行 {there}，再用其他命令。", f"This is the replaced program. Run {there} first, then use other commands."));return selfhost.EXIT_CONFIG
    if op=='serve' and selfhost.SYSTEM=='linux':
        if len(args)!=1:print(ui("此操作不接受额外参数。", "No extra arguments allowed."),file=sys.stderr);return selfhost.EXIT_CONFIG
        return selfhost.serve()
    if args == ['doctor', '--summary'] and selfhost.SYSTEM=='linux':
        import linux_doctor
        return linux_doctor.summary()
    if op in ('doctor', 'setup', 'address', 'start', 'stop', 'login', 'check') and len(args)!=1:
        print(ui("此操作不接受额外参数。令牌只在 setup 的隐藏提示中粘贴。", "No extra arguments allowed. Paste the token only at the hidden setup prompt."));return 2
    if op=='doctor':return selfhost.doctor(codex_state)
    if op=="update":
        import updates
        return updates.update(args[1:],"harryhuang0719/OMP---Pocket",False,api)
    if op=="install":
        import installer
        return installer.install(args[1:])
    if args==['setup-local']:
        import network
        return network.setup()
    if op=='setup':return selfhost.setup()
    if op=='address':
        return manual(op)
    if op in ("version","--version","-v"):
        # The installed version's updater runs this in its staging folder before it stops anything.
        # Without the version it prints "Release self-check failed" and leaves the service running.
        if selfhost.APP.parent.name.startswith(".pocket-update-"):
            try:selfhost.require_bun(selfhost.tool("bun"))
            except ValueError as e:print(e,file=sys.stderr);return 0
        print(version());return 0
    if op in ('-h','--help','help'):
        if selfhost.SYSTEM=="darwin":
            print(ui("./omp-pocket  intake on/off/status   从 iCloud 收件", "./omp-pocket  intake on/off/status   iCloud intake"))
        print(ui("选择提示语言   OMP_POCKET_LANG=zh 或 en", "Prompt language   OMP_POCKET_LANG=en or zh"))
        print("./omp-pocket  install [--plan | --terminal] | setup-local | update [--check | --rollback]")
        print("./omp-pocket  hosts list | name <name> | add <origin> [name] | remove <origin> | allow <origin> | deny <origin>")
        print("./omp-pocket  version | doctor | setup | start | address | check | status | pair | reject | revoke | stop")
        if selfhost.SYSTEM=='linux':
            print(ui("              doctor --summary   只显示本机检查摘要，便于反馈", "              doctor --summary   Local check summary for sharing"))
        print(ui("              add [设备名称] | devices | rename <设备ID> <名称> | revoke <设备ID> | native on/off/status | skills [关键词]", "              add [device name] | devices | rename <device ID> <name> | revoke <device ID> | native on/off/status | skills [filter]"))
        print(ui("              codex on/off/status   读 Codex 的会话，看哪些在等你", "              codex on/off/status   Read Codex sessions and see which wait for you"))
        if selfhost.SYSTEM=="darwin":
            print(ui("              remind [分钟数 | off | status]   回复多久没看过，就在这台 Mac 上提醒", "              remind [minutes | off | status]   When this Mac reminds you of a reply that you have not seen"))
        print(ui("              project list | project add 目录 [--name 名称] | project remove 名称", "              project list | project add folder [--name name] | project remove name"))
        print(ui("              share | view <编号> | resume <编号> | mac [编号] | menu | autostart on/off/status", "              share | view <id> | resume <id> | mac [id] | menu | autostart on/off/status"))
        return 0
    if op not in ('autostart', 'menu') and not selfhost.SETTINGS.is_file():
        raise ValueError(selfhost.MISSING)
    if op in ('host','hosts'):
        import hosts
        return hosts.configure(BASE,url(),args[1:])
    if op == "intake":
        import intake
        return intake.configure(Path.home(), selfhost.SYSTEM, args[1:], ui)
    if op in ('project','projects'):return project_menu(args[1:])
    if op=='skills':
        show_skills(' '.join(args[1:]))
        return 0
    if op=='native' and len(args)<=2:return native_mode(args[1] if len(args)==2 else 'status')
    if op=='codex':return codex_mode(args[1:])
    if op=='remind':return remind_mode(args[1:])
    if op=='mac' and len(args)<=2:return mac_panes(args[1] if len(args)==2 else '')
    if args==['menu-stop'] and selfhost.SYSTEM=='darwin':
        try:return menu_stop()
        except StopBusy:return 3
    if op=='login':return manual(op)
    if op=='autostart' and selfhost.SYSTEM=='linux':
        import linux_service
        action=args[1] if len(args)>1 else 'status'
        if action not in ('on','off','status') or len(args)>2:return 2
        return linux_service.autostart(action)
    if op=='autostart':
        app=Path.home()/'Applications/OMP Pocket.app/Contents/MacOS/OMP Pocket'
        if not app.is_file():raise ValueError(ui("请先按 docs/RESTORE.md 安装菜单栏程序。", "Install the menu bar app first. See docs/RESTORE.md."))
        action=args[1] if len(args)>1 else 'status'
        if action not in ('on','off','status'):return 2
        return subprocess.call([str(app),{'status':'--login-status','on':'--register','off':'--unregister'}[action]])
    if op in ('start','stop','check'):return manual(op)
    if op=='devices':
        state=api()
        for d in state.get("devices",[]):
            print(d['id']+'   '+safe(d['label'])+'   '+(ui('已连接   ', "Connected  ") if d.get('connected') else '')+datetime.fromtimestamp(d['expires']/1000).strftime(ui('%Y-%m-%d 到期', "Expires %Y-%m-%d")))
        if not state.get("devices"):print(ui("没有可列出的设备。", "No paired devices."))
        return
    if op=='add':authorize(add=True,label=' '.join(args[1:]));return
    if op=='pair':authorize(''.join(args[1:]),add=len(args)>1);return
    if op=='rename':
        if len(args)<2 or not known_device(args[1]):raise ValueError(ui("请用 ./omp-pocket devices 核对设备 ID", "Run ./omp-pocket devices to check the device ID"))
        label=' '.join(args[2:])
        if not re.fullmatch(LABEL,label):raise ValueError(ui("请使用 1 到 32 位简短设备名。", "Use a device name of 1–32 characters."))
        api('/rename',id=args[1],label=label);print(ui("已改名。", "Device renamed."));return
    if op=='reject':api('/deny');print(ui("已拒绝待处理的设备申请。", "Pending request rejected."));return
    if op=='revoke':
        if len(args)>1:
            if len(args)!=2 or not known_device(args[1]):raise ValueError(ui("请用 ./omp-pocket devices 核对设备 ID", "Run ./omp-pocket devices to check the device ID"))
            api('/forget',id=args[1]);print(ui("已撤销指定设备。", "Device revoked."));return
        api('/forget');print(host_ui("已撤销全部设备信任和连接。Mac 上的任务继续运行。", "Device trust and connections revoked. Mac tasks continue."));return
    if op=='share':print("/collab "+api()['relay']);return
    if op=='view' and len(args)==2:terminal(args[1]);return
    if op=='resume' and len(args)==2:
        z=api('/command',id='',line='/resume '+args[1]);terminal(z['select']);return
    if op=='menu':
        while True:
            try:st=api()
            except OSError:
                print(host_ui("Mac 服务未运行。", "Mac service offline."));v=input(host_ui("输入 start 启动，直接回车退出 › ", "Type start to launch or press Return to exit › ")).strip()
                if v!='start':break
                if manual("start"):break
                continue
            status(st)
            print(host_ui("\n  p 绑定手机    会话编号 查看或续聊    m Mac 窗口    d 项目目录    s 本机技能    r 撤销    q 退出菜单", "\n  p Pair    Session ID View or resume    m Mac windows    d Projects    s Mac skills    r Revoke    q Quit menu"))
            v=input("  › ").strip()
            if v=='q':break
            try:
                if v=='p':authorize()
                elif v=='s':
                    keyword=input(ui("筛选技能或工具，直接回车查看全部 › ", "Filter skills or tools, or press Return for all › ")).strip()
                    show_skills(keyword)
                elif v=='d':
                    project_menu(["list"])
                    folder=input(ui("输入要登记的完整项目路径，回车返回 › ", "Full project path to add, or Return to go back › ")).strip()
                    if folder:project_menu(["add",folder])
                elif v=='m':
                    mac_panes()
                    key=input(host_ui('输入 Mac 会话编号，回车返回 › ', "Mac session ID, or Return to go back › ")).strip()
                    if key:mac_panes(key)
                elif v=='r' and input(ui('输入 revoke 撤销设备信任 › ', "Type revoke to remove device trust › ")).strip()=='revoke':api('/forget')
                elif re.fullmatch(r'[a-f0-9]{8}(?:-[0-9a-f]{4})?',v):terminal(api('/command',id='',line='/resume '+v)['select'])
            except ValueError as e:print(ui("操作未完成", "Action incomplete"),safe(e))
        return
    if op not in ('status','--status'):print(ui("用 ./omp-pocket help 查看命令。", "Run ./omp-pocket help to list commands."));return 2
    status(api())
if __name__=='__main__':
    try:sys.exit(main())
    except (EOFError,KeyboardInterrupt):print(ui("操作已取消。", "Canceled."));sys.exit(1)
    except (OSError,http.client.HTTPException,subprocess.SubprocessError):
        print(ui("本机服务暂不可用。请检查安装和目录权限，运行 ./omp-pocket doctor 或 ./omp-pocket start。", "Service unavailable. Check setup and permissions. Run ./omp-pocket doctor or ./omp-pocket start."));sys.exit(1)
    except ValueError as e:print(ui("操作未完成", "Action incomplete"),safe(e)[:200]);sys.exit(1)
    except (KeyError,TypeError):print(ui("请核对本机安装文件与版本。","Check the local installation and release metadata."));sys.exit(1)
