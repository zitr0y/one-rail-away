import sys
from multiprocessing import Pool
from check import *
raw=json.loads((K/"data/graph/trips.json").read_text())["trips_by_date"]["2027-01-05"]; trips=[Trip(**t) for t in raw]
n,net,_,info,_=query.load("main"); ix={s:i for i,s in enumerate(ids)}; fx={ix[a]:[(ix[b],m) for b,m in v if b in ix] for a,v in foot.items() if a in ix}
def one(o):
    py=compute_reachability(trips,ids[o],footpaths=fps); r,_,_=query.run(n,o); same=fast=slow=miss=0; ex=[]
    for s in range(len(ids)):
        best={j.trains:j.duration_min for j in py.get(ids[s],[])}
        for k in range(3):
            a=min([v for q,v in best.items() if q<=k+1],default=32000); b=int(r["dur"][s][:k+1].min())
            if a==b: same+=a<32000
            elif b<a: fast+=1
            else: slow+=1; miss+=b>=32000; ex.append((name[ids[o]],name[ids[s]],k+1,a,b))
    x,bad=replay(net,r,o,fx); return same,fast,slow,miss,x,bad,ex[:2]
if __name__=="__main__":
    random.seed(9); os_=random.sample(range(len(ids)),300)
    with Pool(4) as p: R=list(p.imap_unordered(one,os_,4))
    print("same,faster,slower,missing,replayed,bad",[sum(r[i] for r in R) for i in range(6)],[e for r in R for e in r[6]][:6])
