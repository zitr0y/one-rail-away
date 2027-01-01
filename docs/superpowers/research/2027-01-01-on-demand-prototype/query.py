import ctypes as C, pickle, sys, time, json, gzip, statistics as S, random, resource
import numpy as np
lib=C.CDLL("./router.so"); P32,P16=C.POINTER(C.c_int32),C.POINTER(C.c_int16)
class Net(C.Structure): _fields_=[("ns",C.c_int32),("np",C.c_int32),("pstop0",P32),("pstops",P32),("ptrip0",P32),("ptime0",P32),("times",P16),("sp0",P32),("sp",P32),("sppos",P32),("fp0",P32),("fp",P32),("fpmin",P32)]
HOP=np.dtype([("trip","i4"),("board","i4"),("alight","i4"),("from","i4")]); RES=np.dtype([("dur","i2",3),("useful","i2",3),("hop",HOP,(3,3))])
def load(f):
    net,ids,info,names=pickle.load(open(f+".pkl","rb")); n=Net(len(ids),len(net["ptime0"]))
    for k,v in net.items(): setattr(n,k,v.ctypes.data_as(P16 if k=="times" else P32))
    return n,net,ids,info,names
def run(n,o):
    r=np.zeros(n.ns,RES); t=time.perf_counter(); k=lib.route(C.byref(n),o,10,r.ctypes.data_as(C.c_void_p)); return r,(time.perf_counter()-t)*1000,k
if __name__=="__main__":
    for f in ("nosbahn","all"):
        n,net,ids,info,names=load(f); at={x[0]:i for i,x in reversed(list(enumerate(info)))}
        print(f,"stations",len(ids))
        for o in ("Berlin Hbf","Köln Hbf","Frankfurt(Main)Hbf","München Hbf","Duisburg Hbf","Paris Est","Praha hl.n."):
            if o not in at: continue
            r,ms,k=run(n,at[o]); print(f"  {o:20} {ms:7.0f} ms {k:4} departures, reaches",(r['dur'].min(1)<32000).sum())
        random.seed(1); t=[]; 
        for o in random.sample(range(len(ids)),150): t.append(run(n,o)[1])
        t.sort(); print("  150 random starts: median %.0f ms, p95 %.0f, max %.0f"%(t[75],t[142],t[-1]),"process MB",resource.getrusage(resource.RUSAGE_SELF).ru_maxrss//1024)
