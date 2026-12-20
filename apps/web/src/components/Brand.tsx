export function Brand() {
  return <div className="brand">
    <svg width="34" height="36" viewBox="0 0 34 36" aria-hidden="true">
      <path d="M1 9 17 1l16 8-16 8Z" fill="#51e2cf"/>
      <path d="m1 14 16 8 16-8v6l-16 8-16-8Z" fill="#20bcae"/>
      <path d="m1 24 16 8 16-8v4l-16 8-16-8Z" fill="#148e91"/>
    </svg>
    <span>ERP <small>Financial control</small></span>
  </div>;
}

export function Skyline() {
  const towers: [number, number, number, number][] = [[-5,395,110,190],[152,394,94,280],[302,336,122,380],
    [470,315,90,315],[624,320,124,350],[40,485,145,250],[225,485,112,215],
    [407,461,145,420],[586,474,100,235],[315,553,135,250],[540,560,115,250]];
  return <svg className="skyline" viewBox="0 -140 660 610" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="glass" x2="0" y2="1">
        <stop stopColor="#207180"/><stop offset="1" stopColor="#0a243d"/>
      </linearGradient>
      <pattern id="windows" width="10" height="13" patternUnits="userSpaceOnUse">
        <path d="M0 0V13H10" stroke="#8cdfde" strokeWidth="1" fill="none" opacity=".52"/>
      </pattern>
    </defs>
    {towers.map(([x,y,w,h],i) => <g key={i} transform={'translate('+x+' '+(y-h)+')'} stroke="#80e1d3" strokeWidth=".65">
      <path d={'M-'+w+' 0 0 -'+w/2+' '+w+' 0 0 '+w/2+'Z'} fill={i===7?'#55cfbf':'#236777'}/>
      {[-1,1].map(side=><g key={side} transform={'matrix('+side+' -.5 0 1 0 '+w/2+')'}>
        <rect width={w} height={h} fill={side===1?'#0c2942':'url(#glass)'}/>
        <rect width={w} height={h} fill="url(#windows)" opacity={side === 1 ? 0.48 : 1}/>
      </g>)}
    </g>)}
  </svg>;
}
