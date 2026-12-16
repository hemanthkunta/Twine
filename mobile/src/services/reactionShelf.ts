import { reactions } from './reactionPack';
import { matchesReaction } from './reactionSearch';

// Keep only pack IDs for this process's lifetime. Never store chat IDs or text.
export type Shelf = 'All' | 'Favorites' | 'Recent';
type Collection = {favorites:string[], recent:string[]};
const accounts = new Map<string,Collection>();
export function reactionShelf(account?:string) {
    const items = account && accounts.get(account) || {favorites:[], recent:[]};
    if (account) accounts.set(account,items);
    return {
        saved: (id:string) => items.favorites.includes(id),
        toggle(id:string) {
            items.favorites = items.favorites.includes(id)
                ? items.favorites.filter(i=>i!==id) : [id,...items.favorites];
        },
        select(id:string) {
            items.recent = [id,...items.recent.filter(i=>i!==id)].slice(0,6);
        },
        list(shelf:Shelf, query:string) {
            const ids = shelf==='Recent' ? items.recent : items.favorites;
            const choices = shelf==='All' ? reactions : ids.flatMap(id=>reactions.filter(r=>r.id===id));
            return choices.filter(r=>matchesReaction(r,query));
        },
    };
}
