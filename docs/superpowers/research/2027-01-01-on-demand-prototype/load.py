"""One weekday of the main network plus the German regional trains as flat arrays."""
import bisect, json, re, sys, time, zipfile, resource
from collections import Counter, defaultdict
from array import array
from pathlib import Path
import numpy as np
K=Path.home()/".cache/onestopeurope-night/sk"; sys.path.insert(0,str(K))
from pipeline.feeders import _Places,_typical_weekday,_line_name
from pipeline.gtfs import _get,_minutes,_parse_calendar,_require,_row_reader,calendar_active_services
def main_trips(day):
    raw=json.loads((K/"data/graph/trips.json").read_text()); d=raw["trips_by_date"]; day=day if day in d else sorted(d)[1]
    return [(t["train"],[(s["station"],s["arr"],s["dep"]) for s in t["stops"]]) for t in d[day]]
def regional(stations,allow):
    known=_Places()
    for s in stations: known.add(s["id"],s["name"],s["lat"],s["lon"])
    with zipfile.ZipFile(K/"data/raw/db_regional.zip") as zf:
        col,rows=_row_reader(zf,"routes.txt"); lines={_require(r,col,"route_id"):_get(r,col,"route_short_name") for r in rows}
        lines={k:_line_name(v) for k,v in lines.items() if re.search(allow,v)}
        col,rows=_row_reader(zf,"trips.txt"); trips={_require(r,col,"trip_id"):(_require(r,col,"service_id"),x) for r in rows if (x:=_require(r,col,"route_id")) in lines}
        cal=_parse_calendar(zf); day=_typical_weekday(cal,Counter(s for s,_ in trips.values())); act=calendar_active_services(cal,day)
        line={t:lines[x] for t,(s,x) in trips.items() if s in act}
        col,rows=_row_reader(zf,"stops.txt"); stops={_require(r,col,"stop_id"):(_get(r,col,"parent_station"),_require(r,col,"stop_name"),float(_require(r,col,"stop_lat")),float(_require(r,col,"stop_lon"))) for r in rows}
        of,new={},{}
        def res(i):
            if i not in of:
                p,n,la,lo=stops[i]
                if p in stops: of[i]=res(p)
                else:
                    k=known.find(n,la,lo)
                    if k is None: k="regional:"+i; new[k]=(n,la,lo); known.add(k,n,la,lo)
                    of[i]=k
            return of[i]
        calls=defaultdict(list); col,rows=_row_reader(zf,"stop_times.txt")
        for r in rows:
            t=_require(r,col,"trip_id")
            if t in line: calls[t].append((int(_require(r,col,"stop_sequence")),res(_require(r,col,"stop_id")),_minutes(_require(r,col,"arrival_time")),_minutes(_require(r,col,"departure_time"))))
    return day,[(line[t],[c[1:] for c in sorted(v)]) for t,v in calls.items()],new
def pack(trips,ids,foot):
    """Trains with the same stops become one pattern, split where one overtakes another."""
    groups=defaultdict(list)
    for n,(name,st) in enumerate(trips): groups[tuple(s for s,_,_ in st)].append((n,[x for _,a,d in st for x in (a,d)]))
    pats=[]
    for stops,ts in groups.items():
        ts.sort(key=lambda t:t[1]); layers=[]
        for t in ts:
            for l in layers:
                if all(x<=y for x,y in zip(l[-1][1],t[1])): l.append(t); break
            else: layers.append([t])
        pats+=[(stops,l) for l in layers]
    ix={s:i for i,s in enumerate(ids)}
    pstop0,ptrip0,ptime0=[0],[0],[]; pstops,times,order=array("i"),array("h"),[]
    at=defaultdict(list)
    for p,(stops,l) in enumerate(pats):
        ptime0.append(len(times))
        for pos,s in enumerate(stops): pstops.append(ix[s]); at[ix[s]].append((p,pos))
        for n,t in l: times.extend(t); order.append(n)
        pstop0.append(len(pstops)); ptrip0.append(len(order))
    I=lambda x:np.array(x,dtype=np.int32); sp0,sp,spp=[0],[],[]; f0,f,fm=[0],[],[]
    for i,s in enumerate(ids):
        for p,pos in at[i]: sp.append(p); spp.append(pos)
        sp0.append(len(sp))
        for b,m in foot.get(s,()):
            if b in ix: f.append(ix[b]); fm.append(m)
        f0.append(len(f))
    return dict(pstop0=I(pstop0),pstops=I(pstops),ptrip0=I(ptrip0),ptime0=I(ptime0),times=np.array(times,dtype=np.int16),sp0=I(sp0),sp=I(sp),sppos=I(spp),fp0=I(f0),fp=I(f),fpmin=I(fm)),order
if __name__=="__main__":
    import pickle
    t=time.time(); g=json.loads((K/"data/graph/stations.json").read_text())["stations"]
    from pipeline.cities import load_transfers; from pipeline.models import Station
    fps,_=load_transfers(K/"cities.toml",[Station(**s) for s in g]); foot=defaultdict(list)
    for a,b,sec,_m in fps: foot[a].append((b,sec//60)); foot[b].append((a,sec//60))
    m=main_trips("2027-01-05"); print("main trains",len(m))
    S=r"^(?!S\s?\d|S$|U\s?\d|C\s?\d|AUTOZUG)"
    for label,allow in (("nosbahn",S),("all",".")):
        day,r,new=regional(g,allow); ids=[s["id"] for s in g]+list(new); tr=m+r
        net,order=pack(tr,ids,foot); size=sum(a.nbytes for a in net.values())
        info={s["id"]:(s["name"],s["lat"],s["lon"]) for s in g}|new
        pickle.dump((net,ids,[info[i] for i in ids],[tr[n][0] for n in order]),open(label+".pkl","wb"))
        print(label,day,"trains",len(tr),"stations",len(ids),"patterns",len(net["ptime0"]),"stop times",len(net["times"])//2,"array MB",round(size/1e6,1),"s",round(time.time()-t),"peak MB",resource.getrusage(resource.RUSAGE_SELF).ru_maxrss//1024,flush=True)
