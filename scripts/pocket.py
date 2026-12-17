#!/usr/bin/env python3
"""Mac-only front end. The HTTPS service never accepts these operator routes."""
import os,sys,http.client,json,socket,stat,select,subprocess,time,re,unicodedata
from pathlib import Path
from datetime import datetime
APP=Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP / 'scripts'))
import selfhost
BASE=selfhost.ROOT
SOCK=BASE/"control.sock"
def url():
    return selfhost.address(selfhost.read())
def safe(v):
    return ''.join(c for c in str(v) if c=='\n' or not unicodedata.category(c).startswith('C'))
class Local(http.client.HTTPConnection):
    def connect(self):
        selfhost.private(BASE, stat.S_ISDIR)
        s=SOCK.lstat()
        if not stat.S_ISSOCK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077:raise OSError("permissions")
        self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        self.sock.settimeout(185);self.sock.connect(str(SOCK))
def api(path="/state",**data):
    c=Local('pocket.local')
    try:
        c.request("GET" if path=="/state" else "POST",path,body=None if path=="/state" else json.dumps(data))
        r=c.getresponse()
        d=json.loads(r.read(3000000))
        if r.status!=200:raise ValueError(d.get("error","local"))
        return d
    finally:c.close()
def authorize(code="",add=False,label=""):
    state=api()
    if not state["pending"]:
        print("当前没有待核对的申请。请用手机 Safari 打开 "+url())
        selfhost.phone_steps()
        if state["enrolled"]:print("已有受信设备。")
        return
    if not code:
        print("请输入新设备屏幕的 8 位编号。邮箱验证码只填写在 Cloudflare 登录页。")
        if state["enrolled"] and not add:
            choice=input("回车保留原设备并添加新设备，输入 replace 才会撤销全部旧设备 › ").strip()
            if choice not in ("","replace"):raise ValueError("已取消绑定")
            add=choice!="replace"
        if add and not label:
            label=input("为新设备取名，如 iPad（可留空） › ").strip()
        code=input("编号 › ")
    code=code.replace(" ","").replace("-","").strip().upper()
    if not re.fullmatch('[0-9A-F]{8}',code) or code!=state['pending']:
        print("设备编号不一致，未绑定。");sys.exit(2)
    if add and "devices" not in state:raise ValueError("请先更新 Mac 服务，保留原设备。")
    if add and len(state["devices"])>=4:raise ValueError("最多四台设备，请先从 devices 列表撤销不再使用的设备。")
    if label and not re.fullmatch(r'[\w .-]{1,32}',label):raise ValueError("请使用 1 到 32 位简短设备名。")
    api("/approve",code=code,add=add,**({"label":label} if label else {}))
    print("已绑定。回到手机输入 /lab 测试收发，或输入 /notify 开启通知并发送测试通知。")
def resolve(state,selector):
    items=[x for x in state["live"] if selector in (x['short'],x['id'])]
    if len(items)!=1:raise ValueError("找不到这条在线会话")
    return items[0]
def version():
    return "OMP Pocket "+json.loads((APP/"package.json").read_text())["version"]
def status(st):
    print(version()+"  ·  "+url())
    if 'connector' in st: print("连接器    "+{'registered':'已注册','starting':'连接中','stopped':'已退出'}[st['connector']])
    print("设备信任  "+("已绑定" if st["enrolled"] else "未绑定")+"   当前连接  "+("已配对" if st['paired'] else "等待手机"))
    if "nativeNew" in st:print("手机新建  "+("Mac 原生   单独隔离用 /isolated" if st["nativeNew"] else "隔离工作区"))
    if "keepAwake" in st:print("长任务保活  "+("生效中" if st.get("awake") else "待命" if st["keepAwake"] else "关闭")+"   手机 /health 可调整")
    if st["pending"]:print("有新设备申请。运行 ./omp-pocket pair 核对。")
    if st.get("devices"):print("已信任    "+str(len(st["devices"]))+"/4    ./omp-pocket devices")
    print("\n旧窗口手动接入     /collab "+st['relay'])
    print("只读分享             /collab view "+st['relay'])
    print("结束分享             /collab stop")
    print("\n  编号       来源      状态   会话")
    for x in st['live']:
        mode={'workspace':'Pocket','lab':'LAB','share':'Mac'}.get(x['kind'],'Mac')
        print("  "+str(x['short'])+"   "+mode.ljust(8)+"  "+("忙  " if x['busy'] else "就绪")+"   "+safe(x['alias']))
    for x in st['archive']:
        if not x['active']:print("  "+x['short']+"   Pocket    已存   "+safe(x['alias']))
    if not st['live'] and not st['archive']:print("  手机用 /new 新建，或 /attach 查看分享方式。")
def print_row(r):
    ts=datetime.fromtimestamp(r['at']/1000).strftime('%H:%M')
    role={'phone':'you','mac':'mac','assistant':'omp','tool':'  ↳','command':'  ❯','output':'  ·','error':'  !'}.get(r['role'],'   ')
    print(ts+'  '+role+'  '+safe(r['text']).replace('\n','\n            '),flush=True)
def terminal(selector):
    s=api(); x=resolve(s,selector)
    print("\n"+safe(x["alias"])+" · "+x["short"]+"    :q 退出观看，不结束会话",flush=True)
    if x['kind']=="workspace":print("直接输入文字可续聊。/session  /usage  /tools  /stop  /ls")
    else:print("此窗口只查看输出，控制请使用原 Mac 终端或手机。")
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
                if x['kind']!="workspace":print("只读查看");continue
                if line.startswith('/'):
                    if line.strip() in ['/new','/resume','/lab','/attach','/close']:print("请用手机或管理菜单切换会话。");continue
                    api('/command',id=x['id'],line=line.strip())
                else:api('/input',id=x['id'],text=line.rstrip('\n'))
            except ValueError as e:print("操作未执行",safe(e))
def manual(action):
    return selfhost.manage(action,api)
def mac_panes(selector=''):
    """Attach only to OMP processes launched by this user's history picker."""
    mux=Path(selfhost.tool('tmux'))
    sock=Path.home()/'.local/share/omp-pocket/mac.tmux.sock'
    if not sock.exists():
        print("暂无由手机恢复的 Mac 窗口。")
        return 0
    meta=sock.lstat()
    if not stat.S_ISSOCK(meta.st_mode) or meta.st_uid!=os.getuid():raise ValueError("本机连接状态异常")
    base=[str(mux),'-S',str(sock)]
    found=subprocess.run([*base,'list-sessions','-F','#{session_name}'],capture_output=True,text=True,timeout=3)
    panes=[n for n in found.stdout.splitlines() if re.fullmatch(r'mac-[0-9a-f-]{36}',n)]
    if not panes:
        print('暂无由手机恢复的 Mac 窗口。')
        return 0
    if not selector:
        for n in panes:print('  ./omp-pocket mac '+n[4:17])
        print('用上方命令进入原窗口，按 Ctrl+B 再按 D 退出查看。')
        return 0
    selector=selector.replace('-','')
    if not re.fullmatch('[0-9a-f]{8,32}',selector):raise ValueError("请输入 Mac 会话编号")
    exact=[n for n in panes if n[4:].replace('-','').startswith(selector)]
    if len(exact)!=1:raise ValueError("编号找不到或不唯一。运行 ./omp-pocket mac 查看列表。")
    if not sys.stdin.isatty():raise ValueError("请在 Mac 终端打开")
    return subprocess.call([*base,'attach-session','-t','='+exact[0]])
def native_mode(action):
    selfhost.private(BASE,stat.S_ISDIR)
    marker=BASE/'native-new.enabled'
    if action not in ('on','off','status'):raise ValueError("使用 ./omp-pocket native on、off 或 status")
    available=selfhost.read()['discoverMac']
    if os.path.lexists(marker):
        selfhost.private(marker)
        if marker.stat().st_size:raise ValueError("原生模式配置异常")
    if action=='on':
        if not available:raise ValueError("请在 Mac 设置中先允许列出 Mac 会话。")
        if not marker.exists():
            with marker.open('xb'):pass
    if action=='off' and marker.exists():marker.unlink()
    if available and marker.exists():
        print("手机 /new 和 ＋ 运行原生 OMP，可使用本机文件、工具和已登录服务。权限沿用 Mac。")
        print("仅需隔离工作区时，请用 /isolated。")
    else:
        print("手机 /new 和 ＋ 仅新建隔离工作区。")
    if action!='status':print("刷新手机页面后生效。已有会话不变。")
    return 0
def project_menu(args):
    import argparse
    parser = argparse.ArgumentParser(prog="./omp-pocket project",
        description="在这台 Mac 管理手机可选的原生 OMP 工作目录。")
    actions = parser.add_subparsers(dest="action")
    view = actions.add_parser("list", help="查看已登记目录")
    new = actions.add_parser("add", help="登记项目，已有项目会更新设置")
    new.add_argument("folder")
    new.add_argument("--name", default="", help="手机显示的名称")
    new.add_argument("--model", default="", help="本机 OMP 模型名，默认沿用 OMP")
    new.add_argument("--thinking", default="", choices=[
        "off","minimal","low","medium","high","xhigh","max","persistent","auto"])
    new.add_argument("--skill", dest="skills", action="append", default=[],
                     help="列到项目常用技能中，可重复填写，不会自动执行")
    new.add_argument("--new-only", action="store_true", help="保留已有项目及其设置")
    remove = actions.add_parser("remove", help="移除新建入口，保留文件和会话")
    remove.add_argument("name")
    for action in (view, new, remove):
        action.add_argument("--json", action="store_true", help="仅在本机输出清单，含完整路径")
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
        message = {
            "projectPath": "请选自己拥有且其他用户不可写的项目目录，不能用链接、主目录或磁盘根目录。",
            "conflict": "项目名重复，请改用其他名称。",
            "projects": "项目清单不可读取，请核对文件和权限。",
            "projectSettings": "请核对名称、模型、推理等级和技能名。",
            "projectChanged": "找不到这个项目，请刷新清单后再试。",
            "projectExists": "该项目已登记，原有设置保留。要改设置，请使用 project add 命令。",
            "limit": "项目清单已满。"
        }.get(str(e), "请核对 Pocket 服务是否为 1.2.0 或更新版本。")
        raise ValueError(message) from None
    if getattr(opts,"json",False):
        print(json.dumps(result,ensure_ascii=False))
        return 0
    if not result.get("enabled"):
        print("当前未启用原生新建，手机不会显示项目入口。")
    projects = result.get("projects",[])
    if not projects:
        print("尚无目录。运行 ./omp-pocket project add ~/你的项目")
    for p in projects:
        print(safe(p["name"]), "·", "可用" if p.get("available") else "目录已变化", "·", safe(p["root"]))
        details = [p.get("model"),p.get("thinking"),*p.get("skills",[])]
        if any(details):
            print("  "+" · ".join(safe(x) for x in details if x))
    return 0

def main():
    args=sys.argv[1:];op=args[0] if args else 'status'
    os.umask(0o077)
    if op in ('doctor', 'setup', 'address', 'start', 'stop', 'login', 'check') and len(args)!=1:
        print("此操作不接受额外参数。令牌只在 setup 的隐藏提示中粘贴。");return 2
    if op=='doctor':return selfhost.doctor()
    if op=='setup':return selfhost.setup()
    if op=='address':
        return manual(op)
    if op in ("version","--version","-v"):print(version());return 0
    if op in ('-h','--help','help'):
        print("./omp-pocket  version | doctor | setup | start | address | check | status | pair | reject | revoke | stop")
        print("              add [设备名称] | devices | revoke <设备ID> | native on/off/status | skills [关键词]")
        print("              project list | project add 目录 [--name 名称] | project remove 名称")
        print("              share | view <编号> | resume <编号> | mac [编号] | menu | autostart on/off/status")
        return 0
    if op not in ('autostart', 'menu') and not selfhost.SETTINGS.is_file():
        raise ValueError(selfhost.MISSING)
    if op in ('project','projects'):return project_menu(args[1:])
    if op=='skills':
        print(safe(api('/skills',filter=' '.join(args[1:]))['text']))
        return 0
    if op=='native' and len(args)<=2:return native_mode(args[1] if len(args)==2 else 'status')
    if op=='mac' and len(args)<=2:return mac_panes(args[1] if len(args)==2 else '')
    if op=='login':return manual(op)
    if op=='autostart':
        app=Path.home()/'Applications/OMP Pocket.app/Contents/MacOS/OMP Pocket'
        if not app.is_file():raise ValueError("请先按 docs/RESTORE.md 安装菜单栏程序。")
        action=args[1] if len(args)>1 else 'status'
        if action not in ('on','off','status'):return 2
        return subprocess.call([str(app),{'status':'--login-status','on':'--register','off':'--unregister'}[action]])
    if op in ('start','stop','check'):return manual(op)
    if op=='devices':
        state=api()
        for d in state.get("devices",[]):
            print(d['id']+'   '+safe(d['label'])+'   '+('可控制   ' if d['writing'] else '')+datetime.fromtimestamp(d['expires']/1000).strftime('%Y-%m-%d 到期'))
        if not state.get("devices"):print("没有可列出的设备。")
        return
    if op=='add':authorize(add=True,label=' '.join(args[1:]));return
    if op=='pair':authorize(''.join(args[1:]),add=len(args)>1);return
    if op=='reject':api('/deny');print("已拒绝待处理的设备申请。");return
    if op=='revoke':
        if len(args)>1:
            if len(args)!=2 or not any(x["id"]==args[1] for x in api().get('devices',[])):raise ValueError("请用 ./omp-pocket devices 核对设备 ID")
            api('/forget',id=args[1]);print("已撤销指定设备。");return
        api('/forget');print("已撤销全部设备信任和连接。Mac 上的任务继续运行。");return
    if op=='share':print("/collab "+api()['relay']);return
    if op=='view' and len(args)==2:terminal(args[1]);return
    if op=='resume' and len(args)==2:
        z=api('/command',id='',line='/resume '+args[1]);terminal(z['select']);return
    if op=='menu':
        while True:
            try:st=api()
            except OSError:
                print("Mac 服务未运行。");v=input("输入 start 启动，直接回车退出 › ").strip()
                if v!='start':break
                if manual("start"):break
                continue
            status(st)
            print("\n  p 绑定手机    会话编号 查看或续聊    m Mac 窗口    d 项目目录    s 本机技能    r 撤销    q 退出菜单")
            v=input("  › ").strip()
            if v=='q':break
            try:
                if v=='p':authorize()
                elif v=='s':
                    keyword=input("筛选技能或工具，直接回车查看全部 › ").strip()
                    print(safe(api('/skills',filter=keyword)['text']))
                elif v=='d':
                    project_menu(["list"])
                    folder=input("输入要登记的完整项目路径，回车返回 › ").strip()
                    if folder:project_menu(["add",folder])
                elif v=='m':
                    mac_panes()
                    key=input('输入 Mac 会话编号，回车返回 › ').strip()
                    if key:mac_panes(key)
                elif v=='r' and input('输入 revoke 撤销设备信任 › ').strip()=='revoke':api('/forget')
                elif re.fullmatch(r'[a-f0-9]{8}(?:-[0-9a-f]{4})?',v):terminal(api('/command',id='',line='/resume '+v)['select'])
            except ValueError as e:print("操作未完成",safe(e))
        return
    if op not in ('status','--status'):print("用 ./omp-pocket help 查看命令。");return 2
    status(api())
if __name__=='__main__':
    try:sys.exit(main())
    except (EOFError,KeyboardInterrupt):print("操作已取消。");sys.exit(1)
    except (OSError,http.client.HTTPException,subprocess.SubprocessError):
        print("本机服务暂不可用。请检查安装和目录权限，运行 ./omp-pocket doctor 或 ./omp-pocket start。");sys.exit(1)
    except ValueError as e:print("操作未完成",safe(e)[:80]);sys.exit(1)
