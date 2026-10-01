<script lang="ts">
 import { tree,index,frames,type Node } from '../../benchmarks/common';
 let children = $state<Node[]>([]);
 let { nodes }: { nodes:Map<string,Node> } = $props();
 async function navigate(id:string){children=nodes.get(id)?.children??[];await frames();}
 window.bench={navigate,async update(id,title){const n=await chrome.bookmarks.update(id,{title});nodes.set(id,{...nodes.get(id)!,...n});children=children.map(item=>item.id===id?{...item,title}:item);await frames();}};
 void navigate('2').then(()=>{window.benchReady=performance.now();});
</script>
{#each [false,true] as isLink}
 <div class="list-section">
 {#each children.filter(n=>Boolean(n.url)===isLink) as n (n.id)}
  {#if n.url}
   <a class="list-item" data-item-id={n.id} href={n.url}><div class="list-item-icon">↗</div><span class="list-item-title">{n.title}</span><span class="list-item-url">{new URL(n.url).hostname}</span></a>
  {:else}
   <div role="button" tabindex="0" class="list-item" data-item-id={n.id} onclick={()=>navigate(n.id)} onkeydown={e=>{if(e.key==='Enter')void navigate(n.id);}}><div class="list-item-icon">▣</div><span class="list-item-title">{n.title}</span><span class="list-item-meta">{n.children?.length??0}</span></div>
  {/if}
 {/each}
 </div>
{/each}
