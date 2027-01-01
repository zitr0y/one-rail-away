"""1. replay every journey against the timetable; 2. compare with the current Python search."""
import json,sys,random,time
from collections import defaultdict
from pathlib import Path
from load import K,main_trips,pack
from pipeline.raptor import compute_reachability
from pipeline.models import Trip,Station
from pipeline.cities import load_transfers
import pickle, query, numpy as np
g=json.loads((K/"data/graph/stations.json").read_text())["stations"]; ids=[s["id"] for s in g]; name={s["id"]:s["name"] for s in g}
fps,_=load_transfers(K/"cities.toml",[Station(**s) for s in g]); foot=defaultdict(list)
for a,b,sec,_m in fps: foot[a].append((b,sec//60)); foot[b].append((a,sec//60))
def replay(net,r,o,foot_ix,limit=10**9):
    bad=n=0
    p_of=np.searchsorted(net["ptrip0"],np.arange(net["ptrip0"][-1]),side="right")-1
    for s in range(len(r)):
        for k in range(3):
            d=r["dur"][s][k]
            if d>=32000: continue
            n+=1; at=o; t=None; first=None; ok=True
            for h in r["hop"][s][k][:k+1]:
                tr,b,a=int(h["trip"]),int(h["board"]),int(h["alight"]); p=p_of[tr]; L=net["pstop0"][p+1]-net["pstop0"][p]; base=net["ptime0"][p]+2*(tr-net["ptrip0"][p])*L
                bs,as_=net["pstops"][net["pstop0"][p]+b],net["pstops"][net["pstop0"][p]+a]; dep,arr=net["times"][base+2*b+1],net["times"][base+2*a]
                if first is None: first=dep; ok&=bs==o
                else:
                    wait=10 if bs==at else dict(foot_ix.get(at,())).get(bs,10**6); ok&=t+wait<=dep
                ok&=a>b; at,t=bs*0+as_,arr
            if not(ok and at==s and t-first==d): bad+=1
    return n,bad
if __name__=="__main__":
    raw=json.loads((K/"data/graph/trips.json").read_text())["trips_by_date"]["2027-01-05"]; trips=[Trip(**t) for t in raw]
    tr=main_trips("2027-01-05"); net,order=pack(tr,ids,foot); pickle.dump((net,ids,[(name[i],) for i in ids],[tr[x][0] for x in order]),open("main.pkl","wb"))
    n,net,_,info,_=query.load("main"); ix={s:i for i,s in enumerate(ids)}; fx={ix[a]:[(ix[b],m) for b,m in v if b in ix] for a,v in foot.items() if a in ix}
    random.seed(4); by=defaultdict(int)
    for o in [i for i in range(len(ids)) if name[ids[i]] in("Berlin Hbf","Paris Gare de Lyon","Praha hl.n.","Milano Centrale")]+random.sample(range(len(ids)),10):
        t=time.time(); py=compute_reachability(trips,ids[o],footpaths=fps); tp=time.time()-t; r,ms,_=query.run(n,o)
        same=better=worse=miss=extra=0; ex=[]
        for s in range(len(ids)):
            best={j.trains:j.duration_min for j in py.get(ids[s],[])}
            for k in range(3):
                a=min([v for q,v in best.items() if q<=k+1],default=32000); b=int(r["dur"][s][:k+1].min())
                if a==b: same+=a<32000
                elif b<a: better+=1; extra+=a>=32000
                else: worse+=1; ex.append((name[ids[s]],k+1,a,b))
        print(f"{name[ids[o]][:24]:24} same {same} faster {better} (new {extra}) slower {worse} replay(n,bad) {replay(net,r,o,fx)} python {tp:.2f}s C {ms:.1f}ms",ex[:3],flush=True)
    for f in ("nosbahn","all"):
        m,net2,id2,_,_=query.load(f); x2={s:i for i,s in enumerate(id2)}; fx2={x2[a]:[(x2[b],q) for b,q in v if b in x2] for a,v in foot.items() if a in x2}
        for o in [x2[ids[i]] for i in range(len(ids)) if name[ids[i]] in("Berlin Hbf","München Hbf")]+[len(id2)-7]: print(f,"replay",replay(net2,query.run(m,o)[0],o,fx2))
