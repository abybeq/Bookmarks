import { mount } from 'svelte';
import { tree,index } from '../../benchmarks/common';
import App from './App.svelte';
mount(App,{target:document.getElementById('items-grid')!,props:{nodes:index(await tree())}});
