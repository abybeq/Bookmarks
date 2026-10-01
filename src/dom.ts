/** HTML structure is bundled with the page. Fail early when a required control is missing. */
export function required<T extends HTMLElement=HTMLElement>(id:string):T {
 const node=document.getElementById(id);if(!node)throw new Error(`Missing control: ${id}`);return node as T;
}
export function targetElement(target:EventTarget|null):Element|null {return target instanceof Element?target:null;}
export function closest(target:EventTarget|null,selector:string):HTMLElement|null {return targetElement(target)?.closest<HTMLElement>(selector)??null;}
