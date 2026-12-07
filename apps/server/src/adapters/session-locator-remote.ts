import { ConversationSessionIdSchema, parseJson } from "@orca-board/contract";
import { z } from "zod";
import type {
  SessionLocateResult,
  SessionLocateTarget,
} from "./conversation-types.ts";
import type { HerdrClientPort } from "./herdr-types.ts";
import type { PerMachineSerialQueue } from "./remote-file-slice-reader.ts";

const RemoteLocateResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("empty") }),
  z.object({
    kind: z.literal("located"),
    sessionId: ConversationSessionIdSchema,
    filePath: z.string().min(1),
    fullFilePath: z.string().nullable(),
    fileExists: z.boolean(),
  }),
]);

const REMOTE_LOCATE_PY = [
  "import json,os,re,subprocess,sys",
  "prov,rpid,fpid,cwd=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]),sys.argv[4]",
  "procs={};ch={}",
  "if os.path.isdir('/proc'):",
  " for e in os.listdir('/proc'):",
  "  if not e.isdigit(): continue",
  "  try:",
  "   s=open(f'/proc/{e}/stat').read();rp=s.rfind(')');parts=s[rp+1:].split()",
  "   pid=int(e);ppid=int(parts[1]);st=int(parts[19]);procs[pid]=st;ch.setdefault(ppid,[]).append(pid)",
  "  except Exception: pass",
  "else:",
  " out=subprocess.run(['ps','-eo','pid=,ppid='],capture_output=True,text=True).stdout",
  " for ln in out.splitlines():",
  "  p=ln.split()",
  "  if len(p)>=2 and p[0].isdigit() and p[1].isdigit():",
  "   pid=int(p[0]);ppid=int(p[1]);procs[pid]=None;ch.setdefault(ppid,[]).append(pid)",
  "vis=set();order=[]",
  "for seed in (rpid,fpid):",
  " if seed<=0 or seed in vis: continue",
  " q=[seed]",
  " while q:",
  "  cur=q.pop(0)",
  "  if cur in vis: continue",
  "  vis.add(cur);order.append(cur)",
  "  for c in sorted(ch.get(cur,[])):",
  "   if c not in vis: q.append(c)",
  "if prov=='claude_code':",
  " cdir=os.path.expanduser('~/.claude')",
  " for pid in order:",
  "  sf=os.path.join(cdir,'sessions',f'{pid}.json')",
  "  if not os.path.isfile(sf): continue",
  "  try: d=json.load(open(sf))",
  "  except Exception: continue",
  "  ps=d.get('procStart');st=procs.get(pid)",
  "  if isinstance(ps,int) and ps<=10**12 and st is not None and ps!=st: continue",
  "  sid=d.get('sessionId')",
  "  if not isinstance(sid,str) or not sid: continue",
  "  tp=d.get('transcriptPath')",
  "  if isinstance(tp,str) and tp: fp=tp",
  "  else:",
  "   enc=re.sub(r'[^A-Za-z0-9]','-',d.get('cwd') or cwd)",
  "   fp=os.path.join(cdir,'projects',enc,f'{sid}.jsonl')",
  "   if not os.path.isfile(fp):",
  "    pdir=os.path.join(cdir,'projects')",
  "    if os.path.isdir(pdir):",
  "     for dn in os.listdir(pdir):",
  "      cand=os.path.join(pdir,dn,f'{sid}.jsonl')",
  "      if os.path.isfile(cand): fp=cand;break",
  "  print(json.dumps({'kind':'located','sessionId':sid,'filePath':fp,'fullFilePath':None,'fileExists':os.path.isfile(fp)}));sys.exit(0)",
  " print(json.dumps({'kind':'empty'}));sys.exit(0)",
  "if prov=='agy':",
  " pat=re.compile(r'^(.+)/presence/([A-Za-z0-9._:-]+)\\.lock(?:\\s+\\(deleted\\))?$')",
  " for pid in order:",
  "  fds=[]",
  "  if os.path.isdir(f'/proc/{pid}/fd'):",
  "   try:",
  "    for f in os.listdir(f'/proc/{pid}/fd'):",
  "     try: fds.append(os.readlink(f'/proc/{pid}/fd/{f}'))",
  "     except Exception: pass",
  "   except Exception: pass",
  "  else:",
  "   try:",
  "    out=subprocess.run(['lsof','-Fn','-p',str(pid)],capture_output=True,text=True).stdout",
  "    fds=[ln[1:] for ln in out.splitlines() if ln.startswith('n')]",
  "   except Exception: pass",
  "  for p in fds:",
  "   m=pat.match(p)",
  "   if not m: continue",
  "   dd,sid=m.group(1),m.group(2)",
  "   ld=os.path.join(dd,'brain',sid,'.system_generated','logs')",
  "   fp=os.path.join(ld,'transcript.jsonl');ffp=os.path.join(ld,'transcript_full.jsonl')",
  "   print(json.dumps({'kind':'located','sessionId':sid,'filePath':fp,'fullFilePath':ffp,'fileExists':os.path.isfile(fp)}));sys.exit(0)",
  " print(json.dumps({'kind':'empty'}));sys.exit(0)",
].join("\n");

export async function locateRemoteSession(params: {
  readonly target: SessionLocateTarget;
  readonly herdrClient: HerdrClientPort;
  readonly remoteQueue: PerMachineSerialQueue;
  readonly timeoutSeconds: number;
}): Promise<SessionLocateResult> {
  const { target } = params;
  if (!target.machineConnected || target.hcMachineName === null) {
    return { kind: "unreachable" };
  }
  const machineName = target.hcMachineName;
  return params.remoteQueue.run(target.machineCode, async () => {
    let res;
    try {
      res = await params.herdrClient.execOnMachine({
        machineName,
        machineCode: target.machineCode,
        argv: [
          "python3",
          "-c",
          REMOTE_LOCATE_PY,
          target.provider,
          String(target.rootPid ?? 0),
          String(target.foregroundPid ?? 0),
          target.cwd,
        ],
        timeoutSeconds: params.timeoutSeconds,
      });
    } catch (err: unknown) {
      return err instanceof Error ? { kind: "unreachable" } : { kind: "unreachable" };
    }
    if (res.timed_out || res.code !== 0) {
      return { kind: "unreachable" };
    }
    const stdout = Buffer.from(res.stdout, "base64").toString("utf8").trim();
    if (stdout.length === 0) {
      return { kind: "empty" };
    }
    const parsed = parseJson(stdout, RemoteLocateResultSchema);
    if (parsed.kind === "empty") {
      return { kind: "empty" };
    }
    return {
      kind: "located",
      session: {
        provider: target.provider,
        sessionId: parsed.sessionId,
        filePath: parsed.filePath,
        fullFilePath: parsed.fullFilePath,
        fileExists: parsed.fileExists,
      },
    };
  });
}
