import re, sys
src = open('/root/decoinks/decoinks-frontend/src/index.css').read()
PREFIXES = ('.nq-', '.ncust-', '.al-', '.ns-', '.lb-action-btn', '.lb-action-primary',
            '.dap-', '.live-',
            # Invoice: the New Invoice form and its two print layouts
            '.ni-', '.np-', '.no-')

def wanted(sel):
    return any(p in sel for p in PREFIXES)

def split_rules(css):
    """Yield (selector_or_atrule, body, is_at) for top-level blocks."""
    i, n = 0, len(css)
    out = []
    while i < n:
        # skip whitespace / comments
        while i < n and css[i] in ' \t\r\n':
            i += 1
        if css.startswith('/*', i):
            j = css.find('*/', i)
            i = n if j < 0 else j + 2
            continue
        if i >= n:
            break
        brace = css.find('{', i)
        semi  = css.find(';', i)
        if brace < 0:
            break
        if 0 <= semi < brace:          # @import / @charset style statement
            out.append((css[i:semi+1].strip(), None, True))
            i = semi + 1
            continue
        head = css[i:brace].strip()
        depth, j = 1, brace + 1
        while j < n and depth:
            if css[j] == '{': depth += 1
            elif css[j] == '}': depth -= 1
            j += 1
        body = css[brace+1:j-1]
        out.append((head, body, head.startswith('@')))
        i = j
    return out

keep = []
for head, body, is_at in split_rules(src):
    if body is None:
        continue
    if is_at:
        if head.startswith('@media') or head.startswith('@supports') or head.startswith('@container'):
            inner = [f'{h} {{{b}}}' for h, b, _a in split_rules(body) if b is not None and wanted(h)]
            if inner:
                keep.append(f'{head} {{\n' + '\n'.join('  ' + x for x in inner) + '\n}')
        elif head.startswith('@keyframes'):
            keep.append(f'{head} {{{body}}}')   # cheap; filtered below
        continue
    if wanted(head):
        keep.append(f'{head} {{{body}}}')

css = '\n'.join(keep)
# Keep only the keyframes actually referenced.
names = set(re.findall(r'animation(?:-name)?\s*:[^;]*?([A-Za-z_][\w-]*)', css))
kept = []
for block in keep:
    m = re.match(r'@keyframes\s+([\w-]+)', block)
    if m and m.group(1) not in names:
        continue
    kept.append(block)
print('\n'.join(kept))
