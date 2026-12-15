export function matchesReaction(item: {label:string; tags:string}, query:string) {
  const terms = (item.label + ' ' + item.tags).toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word => terms.includes(word));
}
