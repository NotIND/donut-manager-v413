from pathlib import Path
import runpy, sys, subprocess as sp, unittest, json, types, importlib.util
from unittest.mock import patch, Mock
root=Path(__file__).resolve().parents[1]
helpers=runpy.run_path(str(root/'tests/vps-maintenance.py'))
v=helpers['v']
base=helpers['BackupTests']
ID=helpers['ID']
spec=importlib.util.spec_from_file_location('up',str(root/'scripts/upgrade-app.py'))
up=importlib.util.module_from_spec(spec)
spec.loader.exec_module(up)
class Up(unittest.TestCase):
    def setUp(self):
        base.setUp(self)
        self.files=up.release(v.SRC)
        self.pid=100
        self.calls=[]
        self.control='ok'
        self.link=True
        self.health=True
        def field(unit,key):
            if key=='WorkingDirectory':return str(v.APP)
            if key=='PartOf':return v.DASH if self.link else ''
            if key=='MainPID':return str(self.pid)
            raise ValueError(key)
        def check(slots):
            if not self.health:raise ValueError('health failed')
            self.assertEqual(slots,[1])
        def run(args,**kwargs):
            if args[0]=='sudo':
                self.calls.append(args)
                self.assertIn(args,[['sudo','-n','-l',*up.RESTART],['sudo','-n',*up.RESTART]])
                if '-l' in args:
                    return sp.CompletedProcess(args,int(self.control=='no-list'))
                if self.control=='denied':raise sp.CalledProcessError(1,args)
                self.pid+=1
                return sp.CompletedProcess(args,0)
            return real(args,**kwargs)
        real=sp.run
        def profile(v,act,args):
            if act=='capture':return json.dumps([ID])
            if act=='capture-timers':return json.dumps([{'id':ID,'slot':1,'onlineMs':3600000,'firstStartedAt':1000}])
            if act=='resume-legacy':
                self.assertEqual(args,[ID])
                return b''
            raise ValueError(act)
        for p in (patch.multiple(v,check=Mock(),verify_live=check,status=lambda n,*args:n in [v.DASH,v.worker(1)]),patch.multiple(up,profiles=profile,field=field),patch.object(sp,'run',side_effect=run)):
            p.start()
            self.addCleanup(p.stop)
        self.unchanged=lambda:{p.relative_to(v.APP):p.read_bytes() for p in v.APP.rglob('*') if p.is_file()}
        self.before=self.unchanged()
    def apply(self):up.apply(v,self.files)
    def test_no_permission(self):
        self.control='no-list'
        with self.assertRaises(ValueError):self.apply()
        self.assertEqual(self.before,self.unchanged())
        self.assertEqual(len(self.calls),1)
    def test_partof(self):
        self.link=False
        with self.assertRaises(ValueError):self.apply()
        self.assertEqual(self.before,self.unchanged())
    def test_sudo_demands_password(self):
        self.control='denied'
        (v.APP/'src/maintenance.js').unlink()
        self.before=self.unchanged()
        with self.assertRaises(sp.CalledProcessError):self.apply()
        self.assertEqual(self.before,self.unchanged())
        self.assertEqual(self.pid,100)
    def test_restart_health_failure(self):
        self.health=False
        with self.assertRaises(ValueError):self.apply()
        self.assertEqual(self.before,self.unchanged())
        self.assertEqual(self.pid,102)
    def test_legacy(self):
        self.apply()
        self.assertEqual(self.pid,101)
        self.assertEqual(json.loads((v.APP/'package.json').read_text())['version'],'4.13.0')
        self.assertEqual(v.digest(v.APP/'package.json'),(v.APP/'.runtime/deps.sha256').read_text().strip())
        after=self.unchanged()
        for p in self.before:
            if p.parts[0] in ['data','.env']:
                self.assertEqual(after[p],self.before[p])
        self.assertEqual((next(v.BACKUPS.glob('app-4.13-*'))/'data/dashboard-password').read_bytes(),(v.APP/'data/dashboard-password').read_bytes())
    def prep(self):
        self.manifest['version']='4.4.0'
        (v.APP/'package.json').write_text(json.dumps(self.manifest))
        (v.APP/'.runtime/deps.sha256').write_text(v.digest(v.APP/'package.json'))
        v.run(v.NODE,v.SRC/'scripts/active-profiles.js','seed',v.APP/'data',ID)
        self.before=self.unchanged()
    def test_timers(self):
        self.prep()
        self.apply()
        r=json.loads((v.APP/'data/vpn-workers/1/recoverable-sessions.json').read_text())[ID]
        self.assertEqual(r['runOnlineMs'],3600000)
    def test_timers_denied(self):
        self.prep()
        self.control='denied'
        with self.assertRaises(sp.CalledProcessError):self.apply()
        self.assertEqual(self.before,self.unchanged())
    def test_wrong_source(self):
        with self.assertRaises(ValueError):up.release(self.root/'empty')
    def test_existing_45(self):
        self.check_recent('4.5.0')
    def test_existing_46(self):
        self.check_recent('4.6.0')
    def test_existing_47(self):
        self.check_recent('4.7.0')
    def test_existing_48(self):
        self.check_recent('4.8.0')
    def test_existing_49(self):
        self.check_recent('4.9.0')
    def test_existing_410(self):
        self.check_recent('4.10.0')
    def test_existing_411(self):
        self.check_recent('4.11.0')
    def test_existing_412(self):
        self.check_recent('4.12.0')
    def check_recent(self, version):
        self.manifest['version']=version
        (v.APP/'package.json').write_text(json.dumps(self.manifest))
        (v.APP/'.runtime/deps.sha256').write_text(v.digest(v.APP/'package.json'))
        v.run(v.NODE,v.SRC/'scripts/active-profiles.js','seed',v.APP/'data',ID)
        f=v.APP/'data/vpn-workers/1/recoverable-sessions.json'
        old=f.read_bytes()
        self.apply()
        self.assertEqual(f.read_bytes(),old)
        self.assertEqual(json.loads((v.APP/'package.json').read_text())['version'],'4.13.0')
    def test_decline_edited_stamp(self):
        (v.APP/'.runtime/deps.sha256').write_text('unrecognized')
        self.before=self.unchanged()
        with self.assertRaises(ValueError):self.apply()
        self.assertEqual(self.before,self.unchanged())
if __name__=='__main__':unittest.main(defaultTest='Up',verbosity=2)
