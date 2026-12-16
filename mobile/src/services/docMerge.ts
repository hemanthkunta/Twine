// Work in code points so two edits cannot splice surrogate halves together.
// Conservatively treat multiple disjoint changes from one writer as one span.
export function mergeEdits(base:string, versions:string[]):string|null {
    const original = Array.from(base);
    const edits = [];
    for (const version of new Set(versions)) {
        if (version === base) continue;
        const next = Array.from(version);
        let start=0, end=original.length, last=next.length;
        while (start<end && start<last && original[start]===next[start]) start++;
        while (end>start && last>start && original[end-1]===next[last-1]) { end--; last--; }
        edits.push({start,end,value:next.slice(start,last).join('')});
    }
    edits.sort((a,b)=>a.start-b.start || a.end-b.end);
    let cursor=0, result='', previous=-1;
    for (const edit of edits) {
        if (edit.start<cursor || edit.start===previous) return null;
        result+=original.slice(cursor,edit.start).join('')+edit.value;
        cursor=edit.end;
        previous=edit.start;
    }
    result+=original.slice(cursor).join('');
    return result.length>1000 ? null : result;
}

type Node = {text:string; parents:string[]};
type Graph = Map<string,Node>;

// Follow only unambiguous linear history. Missing, cyclic or divergent bases
// require explicit review. A merged view is virtual until somebody edits it.
function chain(graph:Graph, id:string) {
    const path = new Set<string>();
    let node = graph.get(id);
    while (node && !path.has(id) && path.size<256) {
        path.add(id);
        if (node.parents.length!==1) break;
        id=node.parents[0];
        node=graph.get(id);
    }
    return path;
}

export function mergeHeads(graph:Graph, ids:string[]):string|null {
    if (ids.length>32) return null;
    if (!ids.length) return '';
    const values=ids.map(id=>graph.get(id)!.text);
    if (new Set(values).size===1) return values[0];
    const paths=ids.map(id=>chain(graph,id));
    for (const base of paths[0]) {
        if (paths.every(path=>path.has(base))) return mergeEdits(graph.get(base)!.text, values);
    }
    const frontiers=paths.map(path=>graph.get([...path].pop()!)!.parents.slice().sort());
    const common=frontiers[0];
    if (common.length>1 && common.length<=32 && common.every(id=>graph.has(id)) &&
        frontiers.every(ids=>ids.join()===common.join())) {
        // Only reconstruct a single level of virtual ancestry to bound work on
        // untrusted histories (a nested frontier may be cyclic).
        const branches=common.map(id=>chain(graph,id));
        for (const base of branches[0]) {
            if (branches.every(path=>path.has(base))) {
                const prior=mergeEdits(graph.get(base)!.text,common.map(id=>graph.get(id)!.text));
                return prior===null ? null : mergeEdits(prior,values);
            }
        }
    }
    return null;
}

export function rebaseDraft(graph:Graph, ids:string[], merged:string|null, parents:string[], value:string) {
    if (merged===null || !ids.length || !parents.length || parents.some(id=>!graph.has(id))) return null;
    const base=mergeHeads(graph,parents);
    if (base===null) return null;
    const paths=ids.map(id=>chain(graph,id));
    // Every draft parent must still be reachable, including a previously merged frontier.
    const frontier=new Set(paths.flatMap(path=>[...path]));
    if (!parents.every(id=>frontier.has(id)) &&
        !paths.every(path=>[...path].some(id=>graph.get(id)!.parents.slice().sort().join()===parents.join()))) return null;
    return mergeEdits(base,[value,merged]);
}
