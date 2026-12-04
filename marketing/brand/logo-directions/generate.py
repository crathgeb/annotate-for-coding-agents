import math, sys, os
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    if f.endswith('.svg'): os.remove(os.path.join(out,f))

def bez(p0,p1,p2,p3,t):
    u=1-t; return tuple(u**3*a+3*u*u*t*b+3*u*t*t*c+t**3*d for a,b,c,d in zip(p0,p1,p2,p3))
def path_pts(segs, n=60):
    pts=[]
    for s in segs:
        for i in range(n): pts.append(bez(*s, i/n))
    pts.append(segs[-1][3]); return pts
def tapered(segs, wmax, wmin=1, head=.1, tail=.3):
    pts=path_pts(segs); N=len(pts); L=[];R=[]
    for i,(x,y) in enumerate(pts):
        a=pts[max(i-1,0)]; b=pts[min(i+1,N-1)]
        dx,dy=b[0]-a[0],b[1]-a[1]; d=math.hypot(dx,dy) or 1; nx,ny=-dy/d,dx/d
        t=i/(N-1); k=min(1,t/head,(1-t)/tail); k=math.sin(k*math.pi/2)
        w=wmin+(wmax-wmin)*k
        L.append((x+nx*w/2,y+ny*w/2)); R.append((x-nx*w/2,y-ny*w/2))
    return 'M'+' L'.join(f'{x:.2f} {y:.2f}' for x,y in L+R[::-1])+'Z'

DEFS='''<defs>
 <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c2433"/><stop offset="1" stop-color="#0a0e15"/></linearGradient>
 <radialGradient id="halo" cx=".5" cy=".42" r=".6"><stop offset="0" stop-color="#5b7cff" stop-opacity=".35"/><stop offset="1" stop-color="#5b7cff" stop-opacity="0"/></radialGradient>
 <linearGradient id="btile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4c8dff"/><stop offset=".55" stop-color="#5b6cf6"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient>
 <radialGradient id="bshine" cx=".3" cy=".1" r=".85"><stop offset="0" stop-color="#fff" stop-opacity=".32"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></radialGradient>
 <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".25"/><stop offset=".5" stop-color="#fff" stop-opacity=".04"/><stop offset="1" stop-color="#fff" stop-opacity=".1"/></linearGradient>
 <linearGradient id="ink" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#79c0ff"/><stop offset=".55" stop-color="#6e8cff"/><stop offset="1" stop-color="#b083ff"/></linearGradient>
 <linearGradient id="white" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#e2e7ff"/></linearGradient>
 <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
 <filter id="drop" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="2.5" stdDeviation="2.5" flood-color="#1a1050" flood-opacity=".4"/></filter>
 <mask id="slit"><rect x="-40" y="-40" width="80" height="80" fill="#fff"/><path d="M0 31V2" stroke="#000" stroke-width="2.6" stroke-linecap="round"/><circle cx="0" cy="0" r="4.2" fill="#000"/></mask>
</defs>'''
def tile(bright):
    f,h=('btile','bshine') if bright else ('tile','halo')
    return f'''<rect x="12" y="12" width="104" height="104" rx="26" fill="url(#{f})"/><rect x="12" y="12" width="104" height="104" rx="26" fill="url(#{h})"/><rect x="12.6" y="12.6" width="102.8" height="102.8" rx="25.4" fill="none" stroke="url(#rim)" stroke-width="1.2"/>'''
def svg(name, body, bright):
    if bright: body=body.replace('url(#ink)','url(#white)').replace('url(#glow)','url(#drop)')
    open(f'{out}/{name}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">{DEFS}{tile(bright)}{body}</svg>')

loop=tapered([((92,48),(84,28),(44,24),(31,48)),((31,48),(20,72),(46,98),(72,95)),((72,95),(100,92),(110,64),(100,42)),((100,42),(97,35),(93,31),(86,26))],11,1,.06,.3)
LOOP=f'<path d="{loop}" fill="url(#ink)" filter="url(#glow)"/><circle cx="64" cy="62" r="6" fill="#fff" filter="url(#glow)"/>'

nib="M0 30 L-15 2 C-18 -4 -17 -10 -13 -16 L-8 -24 H8 L13 -16 C17 -10 18 -4 15 2 Z"
swoosh=tapered([((28,96),(46,104),(80,105),(104,90))],8,1,.12,.5)
NIB=f'''<path d="{swoosh}" fill="url(#ink)" filter="url(#glow)"/>
<g transform="translate(68 53) rotate(40) scale(1.3)" filter="url(#drop)">
 <path d="{nib}" fill="url(#ink)" mask="url(#slit)"/>
 <rect x="-10" y="-33" width="20" height="8" rx="2.5" fill="#c9d4ff"/>
 <path d="M-12 -14 L-7 -22 H-2 L-6 -14 C-9 -8 -10 -2 -8 4 L-12 0 C-14 -5 -14 -10 -12 -14Z" fill="#fff" opacity=".3"/>
</g>'''
mark=tapered([((78,54),(62,44),(36,52),(36,66)),((36,66),(36,84),(76,88),(88,74)),((88,74),(96,62),(86,50),(72,49))],6.5,1,.1,.35)
PAGE=f'''<g filter="url(#drop)"><rect x="30" y="30" width="68" height="70" rx="10" fill="#eef2f9"/></g>
<path d="M40 30H88A10 10 0 0 1 98 40V44H30V40A10 10 0 0 1 40 30Z" fill="#cfd8e8"/>
<g fill="#b7c3d8"><rect x="38" y="52" width="36" height="5" rx="2.5"/><rect x="38" y="63" width="48" height="5" rx="2.5"/><rect x="38" y="74" width="28" height="5" rx="2.5"/></g>
<path d="{mark}" fill="#6e8cff"/>
<circle cx="92" cy="40" r="11" fill="#6e8cff" stroke="#fff" stroke-width="2.5"/><text x="92" y="44.6" font-family="-apple-system,Helvetica,Arial" font-weight="700" font-size="13" fill="#fff" text-anchor="middle">1</text>'''
for nm,b in [('1-ink-loop',LOOP),('2-nib',NIB),('3-marked-page',PAGE)]:
    svg(nm+'-night',b,False); svg(nm+'-bright',b,True)

# ---- 4. Marked terminal: a terminal window, its middle line circled, a numbered pin ----
def chevron(x,y,c,w=1.9): return f'<path d="M{x} {y-3}L{x+3.5} {y}L{x} {y+3}" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"/>'
def pin(cx=92,cy=40): return f'<circle cx="{cx}" cy="{cy}" r="11" fill="#6e8cff" stroke="#fff" stroke-width="2.5"/><text x="{cx}" y="{cy+4.6}" font-family="-apple-system,Helvetica,Arial" font-weight="700" font-size="13" fill="#fff" text-anchor="middle">1</text>'
DOTS='<circle cx="38" cy="37" r="2.1" fill="#ff5f57"/><circle cx="45" cy="37" r="2.1" fill="#febc2e"/><circle cx="52" cy="37" r="2.1" fill="#28c840"/>'
LOOP_TIGHT=tapered([((87,58),(70,54.5),(37,55.5),(35.5,65.5)),((35.5,65.5),(34.5,75.5),(82,77),(92.5,68.5)),((92.5,68.5),(97.5,63),(90,58),(76,57.5))],5,1,.1,.35)
TBG='<linearGradient id="tbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#151b28"/><stop offset="1" stop-color="#0b0f17"/></linearGradient>'
TERM=f"""<defs>{TBG}</defs>
<g filter="url(#drop)"><rect x="30" y="30" width="68" height="70" rx="10" fill="url(#tbg)"/></g>
<rect x="30.5" y="30.5" width="67" height="69" rx="9.5" fill="none" stroke="#fff" stroke-opacity=".14"/>
<path d="M40 30H88A10 10 0 0 1 98 40V44H30V40A10 10 0 0 1 40 30Z" fill="#232b3b"/>{DOTS}
{chevron(39,50.5,'#3fb950')}<rect x="46" y="48" width="26" height="5" rx="2.5" fill="#56627a"/>
{chevron(42,65.5,'#3fb950')}<rect x="49" y="63" width="36" height="5" rx="2.5" fill="#79c0ff"/>
{chevron(39,80.5,'#3fb950')}<rect x="46" y="78" width="20" height="5" rx="2.5" fill="#56627a"/>
{chevron(39,91.5,'#3fb950')}<rect x="46" y="88" width="5" height="7" rx="1" fill="#e6edf3"/>
<path d="{LOOP_TIGHT}" fill="#9db2ff"/>{pin()}"""

# ---- 5. Half and half: document left, terminal right, one circled line running across both ----
SPLIT=f"""<defs>{TBG.replace('id="tbg"','id="tbg2"')}<clipPath id="card"><rect x="30" y="30" width="68" height="70" rx="10"/></clipPath></defs>
<g filter="url(#drop)"><rect x="30" y="30" width="68" height="70" rx="10" fill="#eef2f9"/></g>
<g clip-path="url(#card)">
 <rect x="30" y="30" width="34" height="70" fill="#eef2f9"/><rect x="30" y="30" width="34" height="14" fill="#cfd8e8"/>
 <rect x="64" y="30" width="34" height="70" fill="url(#tbg2)"/><rect x="64" y="30" width="34" height="14" fill="#232b3b"/>
</g>{DOTS}
<g fill="#b7c3d8"><rect x="38" y="48" width="20" height="5" rx="2.5"/><rect x="38" y="78" width="16" height="5" rx="2.5"/><rect x="38" y="88" width="22" height="5" rx="2.5"/></g>
<rect x="42" y="63" width="22" height="5" fill="#9fb0c8"/><rect x="42" y="63" width="5" height="5" rx="2.5" fill="#9fb0c8"/>
<rect x="64" y="63" width="20" height="5" fill="#79c0ff"/><rect x="81" y="63" width="5" height="5" rx="2.5" fill="#79c0ff"/>
{chevron(70,50.5,'#3fb950')}<rect x="77" y="48" width="14" height="5" rx="2.5" fill="#56627a"/>
{chevron(70,80.5,'#3fb950')}<rect x="77" y="78" width="5" height="7" rx="1" fill="#e6edf3"/>
<path d="{LOOP_TIGHT}" fill="#6e8cff"/>{pin()}"""
for nm,b in [('4-marked-terminal',TERM),('5-half-and-half',SPLIT)]:
    svg(nm+'-night',b,False); svg(nm+'-bright',b,True)

# ---- 6. Diagonal split: the seam runs top-right to bottom-left and crosses the circled line at its middle ----
DOC_POLY='30,30 77,30 51,100 30,100'; TERM_POLY='77,30 98,30 98,100 51,100'
DIAG=f"""<defs>{TBG.replace('id="tbg"','id="tbg3"')}
<clipPath id="card3"><rect x="30" y="30" width="68" height="70" rx="10"/></clipPath>
<clipPath id="docside"><polygon points="{DOC_POLY}"/></clipPath><clipPath id="termside"><polygon points="{TERM_POLY}"/></clipPath></defs>
<g filter="url(#drop)"><rect x="30" y="30" width="68" height="70" rx="10" fill="#eef2f9"/></g>
<g clip-path="url(#card3)">
 <g clip-path="url(#docside)">
  <rect x="30" y="30" width="68" height="70" fill="#eef2f9"/><rect x="30" y="30" width="68" height="14" fill="#cfd8e8"/>
  <rect x="42" y="63" width="44" height="5" rx="2.5" fill="#9fb0c8"/>
 </g>
 <g clip-path="url(#termside)">
  <rect x="30" y="30" width="68" height="70" fill="url(#tbg3)"/><rect x="30" y="30" width="68" height="14" fill="#232b3b"/>
  <rect x="42" y="63" width="44" height="5" rx="2.5" fill="#79c0ff"/>
 </g>
</g>{DOTS}
<g fill="#b7c3d8"><rect x="38" y="48" width="22" height="5" rx="2.5"/><rect x="38" y="78" width="16" height="5" rx="2.5"/><rect x="38" y="88" width="12" height="5" rx="2.5"/></g>
{chevron(76,50.5,'#3fb950')}<rect x="83" y="48" width="9" height="5" rx="2.5" fill="#56627a"/>
{chevron(68,80.5,'#3fb950')}<rect x="75" y="78" width="13" height="5" rx="2.5" fill="#56627a"/>
{chevron(64,90.5,'#3fb950')}<rect x="71" y="87" width="5" height="7" rx="1" fill="#e6edf3"/>
<path d="{LOOP_TIGHT}" fill="#6e8cff"/>{pin()}"""
svg('6-diagonal-night',DIAG,False); svg('6-diagonal-bright',DIAG,True)

# ---- 7. Minimal: the diagonal split card, one circled line across the seam, the pin. Nothing else. ----
def minimal(cursor):
    cur = {True:'<rect x="84" y="82" width="5" height="8" rx="1" fill="#e6edf3"/>', False:'',
           'prompt': chevron(76,86,'#3fb950',2.4)+'<rect x="83" y="88.5" width="8" height="2.6" rx="1.3" fill="#e6edf3"/>'}[cursor]
    return f"""<defs>{TBG.replace('id="tbg"','id="tbg7"')}
<clipPath id="card7"><rect x="30" y="30" width="68" height="70" rx="12"/></clipPath>
<clipPath id="doc7"><polygon points="{DOC_POLY}"/></clipPath><clipPath id="term7"><polygon points="{TERM_POLY}"/></clipPath></defs>
<g transform="translate(64 65) scale(1.08) translate(-64 -65)">
<g filter="url(#drop)"><rect x="30" y="30" width="68" height="70" rx="12" fill="#eef2f9"/></g>
<g clip-path="url(#card7)">
 <g clip-path="url(#doc7)"><rect x="30" y="30" width="68" height="70" fill="#eef2f9"/><rect x="42" y="62.5" width="44" height="6" rx="3" fill="#a9b7cc"/></g>
 <g clip-path="url(#term7)"><rect x="30" y="30" width="68" height="70" fill="url(#tbg7)"/><rect x="42" y="62.5" width="44" height="6" rx="3" fill="#79c0ff"/></g>
</g>{cur}
<path d="{LOOP_TIGHT}" fill="#6e8cff"/>{pin()}
</g>"""
svg('7-minimal-bright',minimal(True),True); svg('7-minimal-night',minimal(True),False)
svg('7-minimal-nocursor-bright',minimal(False),True)
svg('7-minimal-prompt-bright',minimal('prompt'),True); svg('7-minimal-prompt-night',minimal('prompt'),False)

# ---- 8. No pin; the left side made to look like the web: a pointer and/or a browser address bar ----
POINTER='<path d="M41 38.5V55.5L45.2 51.6L48.4 58.4L51.6 57L48.4 50.3H54.2Z" fill="#1c2433" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>'
PROMPT=chevron(76,86,'#3fb950',2.4)+'<rect x="83" y="88.5" width="8" height="2.6" rx="1.3" fill="#e6edf3"/>'
def web(pointer, bar):
    band = ('<rect x="30" y="30" width="68" height="13" fill="#dde4ef"/>'
            '<rect x="35" y="33.5" width="30" height="6" rx="3" fill="#fff"/>') if bar else ''
    ptr = f'<g transform="translate(41 38.5) scale(1.25) translate(-41 -38.5)">{POINTER}</g>' if pointer and not bar else (POINTER if pointer else '')
    if pointer and bar: ptr = ptr.replace('M41 38.5','M41 47').replace('V55.5','V64').replace('L45.2 51.6','L45.2 60.1').replace('L48.4 58.4','L48.4 66.9').replace('L51.6 57','L51.6 65.5').replace('L48.4 50.3H54.2','L48.4 58.8H54.2')
    return f"""<defs>{TBG.replace('id="tbg"','id="tbg8"')}
<clipPath id="card8"><rect x="30" y="30" width="68" height="70" rx="12"/></clipPath>
<clipPath id="doc8"><polygon points="{DOC_POLY}"/></clipPath><clipPath id="term8"><polygon points="{TERM_POLY}"/></clipPath></defs>
<g transform="translate(64 65) scale(1.08) translate(-64 -65)">
<g filter="url(#drop)"><rect x="30" y="30" width="68" height="70" rx="12" fill="#eef2f9"/></g>
<g clip-path="url(#card8)">
 <g clip-path="url(#doc8)"><rect x="30" y="30" width="68" height="70" fill="#f4f7fc"/>{band}<rect x="42" y="62.5" width="44" height="6" rx="3" fill="#a9b7cc"/></g>
 <g clip-path="url(#term8)"><rect x="30" y="30" width="68" height="70" fill="url(#tbg8)"/><rect x="42" y="62.5" width="44" height="6" rx="3" fill="#79c0ff"/></g>
</g>{PROMPT}
<path d="{LOOP_TIGHT}" fill="#6e8cff"/>{ptr}
</g>"""
for nm,(p,b) in {'8-pointer':(True,False),'8-addressbar':(False,True),'8-both':(True,True)}.items():
    svg(nm+'-bright',web(p,b),True); svg(nm+'-night',web(p,b),False)

# ---- Toolbar version (16/32 px): full-bleed tile, bigger card, thicker loop; no pointer or prompt ----
LOOP_BOLD=tapered([((87,58),(70,54.5),(37,55.5),(35.5,65.5)),((35.5,65.5),(34.5,75.5),(82,77),(92.5,68.5)),((92.5,68.5),(97.5,63),(90,58),(76,57.5))],8,2.5,.1,.3)
def toolbar():
    body=f"""<defs>{TBG.replace('id="tbg"','id="tbgT"')}
<clipPath id="cardT"><rect x="30" y="30" width="68" height="70" rx="12"/></clipPath>
<clipPath id="docT"><polygon points="{DOC_POLY}"/></clipPath><clipPath id="termT"><polygon points="{TERM_POLY}"/></clipPath></defs>
<g transform="translate(64 65) scale(1.42) translate(-64 -65)">
<g clip-path="url(#cardT)">
 <g clip-path="url(#docT)"><rect x="30" y="30" width="68" height="70" fill="#f4f7fc"/><rect x="42" y="62" width="44" height="7" rx="3.5" fill="#a9b7cc"/></g>
 <g clip-path="url(#termT)"><rect x="30" y="30" width="68" height="70" fill="url(#tbgT)"/><rect x="42" y="62" width="44" height="7" rx="3.5" fill="#79c0ff"/></g>
</g>
<path d="{LOOP_BOLD}" fill="#6e8cff"/></g>"""
    t=tile(True).replace('x="12" y="12" width="104" height="104" rx="26"','x="0" y="0" width="128" height="128" rx="28"').replace('x="12.6" y="12.6" width="102.8" height="102.8" rx="25.4"','x=".6" y=".6" width="126.8" height="126.8" rx="27.4"')
    open(f'{out}/toolbar.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">{DEFS}{t}{body}</svg>')
toolbar()
