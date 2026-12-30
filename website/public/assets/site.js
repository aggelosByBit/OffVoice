'use strict';
const byId=id=>document.getElementById(id);
const menu=byId('menu'),nav=byId('nav');
function toggleMenu(show){nav.classList.toggle('open',show);menu.setAttribute('aria-expanded',String(show))}
menu.onclick=()=>toggleMenu(!nav.classList.contains('open'));
nav.onclick=()=>toggleMenu(false);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&nav.classList.contains('open')){toggleMenu(false);menu.focus()}});
for(const key of ['monthly','annual'])byId(key).onclick=()=>{
 const annual=key==='annual';
 byId('annual').setAttribute('aria-pressed',String(annual));
 byId('monthly').setAttribute('aria-pressed',String(!annual));
 byId('total').textContent=annual?'1.089 €':'99 €';
 byId('period').textContent=annual?' / έτος':' / μήνα';
 byId('discount').textContent=annual?'Ετήσια προπληρωμή. Εξοικονόμηση 99 € σε σχέση με 12 μηνιαίες πληρωμές.':'Μηνιαία πληρωμή για τη συμφωνημένη χρήση.';
};
const days=[
 ['Δευ','11/01','Δευτέρα',['09:00','10:00','11:30','13:00','15:00','16:30']],
 ['Τρί','12/01','Τρίτη',['09:30','11:00','12:00','14:30','16:00']],
 ['Πέμ','14/01','Πέμπτη',['10:30','11:00','13:30','15:00']],
 ['Παρ','15/01','Παρασκευή',['09:00','09:30','12:30','14:00','15:30']]
];
const stage=byId('stage');let mode='form',day=0,time='';
function el(type,text,cls='',parent=stage){
 const n=document.createElement(type);n.textContent=text;n.className=cls;parent.append(n);return n
}
function action(text,fn,cls='btn',parent=stage){
 const b=el('button',text,cls,parent);b.type='button';b.onclick=fn;return b
}
function summary(lines){
 const box=el('div','','summary');
 lines.forEach((s,i)=>el(i===0?'strong':'span',s,'',box));
}
function choose(){
 stage.replaceChildren();el('h3','Διαθέσιμες ώρες · Ιανουάριος 2027');
 const ds=el('div','','days'), ts=el('div','','slots');
 const next=action('Έλεγχος ώρας',preview);
 function refresh(){
  Array.from(ds.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(i===day)));
  ts.replaceChildren();next.disabled=!time;
  for(const t of days[day][3]){
   const b=action(t,()=>{time=t;next.disabled=false;for(const opt of ts.children)opt.setAttribute('aria-pressed',String(opt===b))},'',ts);
   b.setAttribute('aria-pressed',String(time===t));
  }
 }
 days.forEach(([abbr,d],i)=>{
  const b=action('',()=>{if(day!==i){day=i;time='';refresh()}},'',ds);
  el('span',abbr,'',b);b.append(d);
 });
 refresh()
}
const chosen=()=>days[day][2]+' '+days[day][1]+' · '+time;
function preview(){
 stage.replaceChildren();el('h3','Ελέγξτε την κράτηση');
 summary([chosen(),'Εικονικός επισκέπτης · 69Χ ΧΧΧ ΧΧΧΧ','Τύπος επίσκεψης · Επανέλεγχος']);
 const edit=action('Αλλαγή ημέρας ή ώρας',choose,'');edit.id='edit';
 action('Επιβεβαίωση',()=>end('Η εικονική κράτηση ολοκληρώθηκε',chosen()+' · Κρατήστε τον κωδικό για μεταφορά ή ακύρωση.',true))
}
function end(title,body,code=false){
 stage.replaceChildren();el('h3',title);el('p',body,'bubble');if(code)el('strong','DEMO42','code');
 action('Δοκιμή από την αρχή',()=>start(mode))
}
function start(v){
 mode=v;time='';day=0;
 document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
 stage.replaceChildren();
 if(v==='form')return choose();
 if(v==='chat'){
  el('p','Θα ήθελα τη Δευτέρα στις 10:00 για επανέλεγχο.','bubble guest');
  el('p','Ποιο είναι το ονοματεπώνυμο και το τηλέφωνό σας;','bubble');
  el('p','Εικονικός επισκέπτης, 69Χ ΧΧΧ ΧΧΧΧ.','bubble guest');
  action('Προεπισκόπηση κράτησης',()=>{time='10:00';preview()})
 }else if(v==='move'){
  el('p','Θέλω να μεταφέρω το DEMO42 για την Τρίτη στις 11:00.','bubble guest');
  summary(['Μεταφορά · DEMO42','Από Δευτέρα 11/01 στις 10:00','Σε Τρίτη 12/01 στις 11:00']);
  action('Επιβεβαίωση μεταφοράς',()=>end('Το ραντεβού μεταφέρθηκε','Η νέα ώρα είναι Τρίτη στις 11:00. Στο παράδειγμα ο κωδικός μένει ίδιος.',true))
 }else{
  el('p','Θα ήθελα να με καλέσει η γραμματεία αν δεν ολοκληρώσω την κράτηση.','bubble guest');
  el('p','Ο επισκέπτης επιλέγει επανάκληση και δίνει όνομα και τηλέφωνο.','bubble');
  action('Τι γίνεται μετά από 15 λεπτά;',()=>end('Ειδοποίηση για επανάκληση','Αν το αίτημα μείνει ημιτελές, το ιατρείο μπορεί να λάβει email με όνομα και τηλέφωνο για να καλέσει τον επισκέπτη.'))
 }
}
for(const btn of document.querySelectorAll('[data-mode]'))btn.onclick=()=>start(btn.dataset.mode);
start('form');