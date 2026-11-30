"""Bounded, data-only exports for the browser's plot and waveform viewers."""
import csv, io, math, re

def csv_plot(text):
    reader=csv.reader(io.StringIO(text));names=next(reader, [])[:33]
    rows=[]
    for row in reader:
        if len(rows)>=20000:break
        try:values=[float(x) for x in row[:len(names)]]
        except ValueError:continue
        if len(values)==len(names) and all(math.isfinite(x) for x in values):rows.append(values)
    stride=max(1, math.ceil(len(rows)/2000));sample=rows[::stride]
    if rows and sample[-1]!=rows[-1]:sample.append(rows[-1])
    return {'kind':'plot','names':names,'rows':sample,'sampled':stride>1}

def vcd_wave(text):
    scopes=[];signals=[];codes={};time=0;end=0;scale='1 ns';events=0;truncated=False
    match=re.search(r'\$timescale\s+(.*?)\s*\$end', text, re.S)
    if match:scale=' '.join(match[1].split())
    for line in text.splitlines():
        p=line.split()
        if not p:continue
        if p[0]=='$scope' and len(p)>2:scopes.append(p[2])
        elif p[0]=='$upscope':scopes=scopes[:-1]
        elif p[0]=='$var' and len(p)>=6:
            if len(signals)>=64:truncated=True;continue
            code=p[3];signal={'name':'.'.join(scopes+[p[4]]),'width':int(p[2]),'values':[]}
            signals.append(signal);codes.setdefault(code,[]).append(signal)
        elif p[0].startswith('#'):
            try:time=int(p[0][1:]);end=max(end,time)
            except ValueError:pass
        elif p[0][0] in '01xXzZbBrR':
            if p[0][0] in 'bBrR':
                if len(p)<2:continue
                value,code=p[0][1:],p[1]
            else:value,code=p[0][0],p[0][1:]
            for signal in codes.get(code,[]):
                if events>=50000:truncated=True;break
                values=signal['values']
                if values and values[-1][0]==time:values[-1][1]=value
                elif not values or values[-1][1]!=value:values.append([time,value]);events+=1
    return {'kind':'wave','timescale':scale,'end':end,'signals':signals,'truncated':truncated}
