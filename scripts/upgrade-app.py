#!/usr/bin/env python3
"""Upgrade an existing 4.2-4.13 systemd install as its normal owner.
The only administrative operation is the same service restart used in 4.3.
Keep the dashboard idle while this runs. Local live backup excludes root VPN files.
Run bash scripts/upgrade-vps.sh from a separate release directory.
"""
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

RESTART = ['systemctl', 'restart', 'donut-manager.service']


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def release(root):
    import vps
    files=[]
    for name in vps.CODE:
        item=root/name
        require(item.exists() and not item.is_symlink(),'Incomplete release. Check '+name)
        for f in item.rglob('*') if item.is_dir() else [item]:
            require(not f.is_symlink(),'Unexpected symlink in source.')
            if '__pycache__' in f.parts or f.suffix=='.pyc':
                continue
            if f.is_file():
                files.append(f.relative_to(root).as_posix())
    return sorted(files)


def field(unit, name):
    return subprocess.check_output(['systemctl','show','-p',name,'--value',unit], text=True).strip()


def pid(unit):
    value = field(unit,'MainPID')
    require(value.isdigit() and int(value)>0, unit+' has no active process.')
    return int(value)


def restart():
    subprocess.run(['sudo','-n',*RESTART],check=True)


def profiles(v, action, args):
    return v.run(v.NODE,v.SRC/'scripts/active-profiles.js',action,v.APP/'data',*args,capture=True)


def atomic_copy(source, dest):
    with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as f:
        tmp = Path(f.name)
    try:
        shutil.copy2(source,tmp)
        os.replace(tmp,dest)
    finally:
        tmp.unlink(missing_ok=True)


def apply(v, files):
    old = v.preflight()
    require(v.status(v.DASH),'The dashboard must already be running.')
    require(Path(field(v.DASH,'WorkingDirectory')).resolve()==v.APP,'Different dashboard installation.')
    require(subprocess.run(['sudo','-n','-l',*RESTART],stdout=subprocess.DEVNULL).returncode==0,
            'Cannot confirm restart permission. No upgrade applied. Check sudo -n -l.')
    v.check(old)
    slots = [i for i in v.SLOTS if v.status(v.worker(i))]
    units = [v.DASH] + [v.worker(i) for i in slots]
    for unit in units[1:]:
        require(v.DASH in field(unit,'PartOf').split(),unit+' is not linked to the dashboard.')
    before = {u:pid(u) for u in units}
    backup = Path(tempfile.mkdtemp(dir=v.BACKUPS,prefix='app-4.13-'))
    print('Private app backup (no system VPN credentials):',backup,flush=True)
    v.copy_tree(v.APP/'data',backup/'data')
    for env in v.APP.glob('.env*'):
        if env.is_file():
            v.copy_tree(env,backup/'config'/env.name)
    for rel in ['data/accounts.json','data/dashboard-password']:
        require(v.digest(backup/rel)==v.digest(v.APP/rel),'Account data changed during backup. Retry when idle.')
    stamp = v.APP/'.runtime/deps.sha256'
    require(not stamp.is_symlink() and stamp.resolve()==stamp,'Unexpected link in runtime path.')
    if stamp.exists():
        require(stamp.read_text().strip()==v.digest(v.APP/'package.json'),'Dependency stamp differs. Check your installation.')
        shutil.copy2(stamp,backup/'deps.sha256')
    for rel in files:
        dest = v.APP/rel
        require(dest.resolve()==dest and not dest.is_symlink(),'Unexpected link at '+rel)
        if dest.exists():
            require(dest.is_file(),'Unexpected path at '+rel)
            saved = backup/'code'/rel
            saved.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(dest,saved)
            require(v.digest(dest)==v.digest(saved),'Could not verify '+rel)
    require([i for i in v.SLOTS if v.status(v.worker(i))]==slots and
            all(pid(u)==before[u] for u in units),'Service state changed. Try again when stable.')
    legacy = []
    timers = []
    if slots and old['version'] in ('4.2.0','4.3.0'):
        legacy = json.loads(profiles(v,'capture',slots))
    if slots and old['version']=='4.4.0':
        timers = json.loads(profiles(v,'capture-timers',slots))
    (backup/'sessions.json').write_text(json.dumps(dict(legacy=legacy,timers=timers)))
    started = False
    changed = []
    journals = []
    try:
        for rel in files:
            dest = v.APP/rel
            dest.parent.mkdir(parents=True,exist_ok=True)
            changed.append(rel)
            atomic_copy(v.SRC/rel,dest)
        if stamp.exists():
            (backup/'new.sha256').write_text(v.digest(v.APP/'package.json')+'\n')
            atomic_copy(backup/'new.sha256',stamp)
        # Stage time counters in a private copy. Never overwrite a later worker update.
        if timers:
            stage = backup/'staging'
            v.copy_tree(backup/'data/accounts.json',stage/'accounts.json')
            for i in slots:
                v.copy_tree(v.APP/f'data/vpn-workers/{i}',stage/f'vpn-workers/{i}')
            original = {p.relative_to(stage):v.digest(p) for p in stage.glob('vpn-workers/*/recoverable-sessions.json')}
            v.run(v.NODE,v.SRC/'scripts/active-profiles.js','seed-timers',stage,json.dumps(timers))
            for rel,old_hash in original.items():
                new_hash = v.digest(stage/rel)
                if new_hash==old_hash:
                    continue
                live = v.APP/'data'/rel
                saved = backup/'timers'/rel
                saved.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(live,saved)
                require(v.digest(saved)==old_hash==v.digest(live),'A worker updated its journal. Retry when stable.')
                journals.append((live,saved,new_hash))
                atomic_copy(stage/rel,live)
        print('Restarting Donut Manager using existing Ubuntu permissions...',flush=True)
        restart()
        started = True
        v.verify_live(slots)
        require(all(pid(u)!=before[u] for u in units),'A worker still has its previous process.')
    except BaseException:
        print('Upgrade failed. Restoring the previous application files.',flush=True)
        for rel in reversed(changed):
            saved,dest = backup/'code'/rel,v.APP/rel
            if saved.exists():
                atomic_copy(saved,dest)
            elif dest.is_file() and v.digest(dest)==v.digest(v.SRC/rel):
                dest.unlink()
        if (backup/'deps.sha256').exists():
            atomic_copy(backup/'deps.sha256',stamp)
        for live,saved,new_hash in journals:
            if live.is_file() and v.digest(live)==new_hash:
                atomic_copy(saved,live)
        print('Previous application files restored.',flush=True)
        if started or any(field(u,'MainPID')!=str(before[u]) for u in units):
            restart()
            if legacy:
                profiles(v,'resume-legacy',legacy)
        raise
    if legacy:
        try:
            profiles(v,'resume-legacy',legacy)
        except Exception:
            print('Check earlier sessions on the dashboard and press Start if needed.')
    print('4.13 verified. Existing system services and boot settings retained.')
    if not v.status(v.DASH,'is-enabled'):
        print('Dashboard auto-start was previously disabled. An administrator must enable it for boot.')


def main():
    os.umask(0o077)
    require(os.getuid()!=0,'Use the normal Ubuntu account.')
    import vps as v
    root=v.SRC
    files=release(root)
    require(root!=v.APP.resolve(),'Use a clean, separate source directory.')
    v.BACKUPS.mkdir(mode=0o700,exist_ok=True)
    require(not v.BACKUPS.is_symlink() and v.BACKUPS.stat().st_uid==os.getuid(),'Check backup folder ownership.')
    v.BACKUPS.chmod(0o700)
    with (v.BACKUPS/'.upgrade-lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        apply(v,files)


if __name__=='__main__':
    try:
        main()
    except subprocess.CalledProcessError as e:
        if e.cmd[0]=='sudo':
            sys.exit('Ubuntu did not complete the restart. Check sudo -n -l and systemctl is-active donut-manager.service.')
        sys.exit('Upgrade stopped. Check the last error above.')
    except (ValueError,KeyError,OSError) as e:
        sys.exit('Upgrade stopped. '+str(e))
