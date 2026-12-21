import { onUnmounted, ref, shallowRef, watch, type Ref } from 'vue';

// 使用浏览器高亮层，搜索不修改原文节点，也不影响划词。
export function useSearch(reader: Ref<HTMLElement | undefined>, follow: Ref<boolean>, content: () => unknown[]) {
  const query = ref('');
  const matches = shallowRef<Range[]>([]);
  const cursor = ref(0);
  function clear() {
    CSS.highlights.delete('matches');
    CSS.highlights.delete('current-match');
  }
  function move(step: number) {
    const area = reader.value;
    const count = matches.value.length;
    if (!area || !count) return;
    follow.value = false;
    cursor.value = (cursor.value + step + count) % count;
    const match = matches.value[cursor.value];
    CSS.highlights.set('current-match', new Highlight(match));
    const offset = match.getBoundingClientRect().top - area.getBoundingClientRect().top;
    area.scrollTop += offset - area.clientHeight / 3;
  }
  watch([query, content], ([value], [previous]) => {
    clear();
    const term = query.value.trim();
    const ranges: Range[] = [];
    if (term && reader.value) {
      const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
      for (const span of reader.value.querySelectorAll('.sentence')) {
        const node = span.firstChild;
        if (!node) continue;
        for (const hit of (node.textContent ?? '').matchAll(pattern)) {
          const range = new Range();
          range.setStart(node, hit.index);
          range.setEnd(node, hit.index + hit[0].length);
          ranges.push(range);
        }
      }
    }
    matches.value = ranges;
    cursor.value = value === previous && cursor.value < ranges.length ? cursor.value : 0;
    CSS.highlights.set('matches', new Highlight(...ranges));
    move(0);
  }, { flush: 'post' });
  onUnmounted(clear);
  return { query, matches, cursor, move };
}
