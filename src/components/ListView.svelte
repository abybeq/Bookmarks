<script lang="ts">
  import { listRows } from './listRows';
  import type { ListSection } from './model';
  let { model }: { model: { sections: ListSection[]; empty: boolean } } = $props();
</script>
{#if model.empty}
  <div class="empty-state">
    <img src="icons/click.svg" alt="" class="empty-state-icon">
    <span class="empty-state-text">To add bookmarks, right-click with your mouse</span>
  </div>
{:else}
  {#each model.sections as section (section.id)}
    <div class="list-section" data-section={section.id} use:listRows={section.rows}></div>
  {/each}
{/if}
