// A civil date is local, never UTC. setFullYear (instead of the Date(y,m,d)
// constructor) also preserves 4-digit years below 0100.
function day(y:number,m:number,d:number) {
  const date=new Date(0);date.setHours(0,0,0,0);date.setFullYear(y,m,d);return date;
}
const pattern=/^\d{4}-\d{2}-\d{2}$/;
export function civil(v:unknown):Date|undefined {
  if(typeof v!=='string'||!pattern.test(v))return;
  const [y,m,d]=v.split('-').map(Number),out=day(y,m-1,d);
  return out.getFullYear()===y&&out.getMonth()===m-1&&out.getDate()===d?out:undefined;
}
export function civilKey(d:Date) {return [String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
