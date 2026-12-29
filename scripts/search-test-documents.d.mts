// Types of scripts/search-test-documents.mjs, for the TypeScript tests that import it.
export interface LayoutItem { str: string; x: number; y: number; size: number; planted: boolean }
export interface PlantedItem extends LayoutItem { page: number }
export interface SearchLayout { pages: { rotate: number; items: LayoutItem[] }[]; planted: PlantedItem[] }
export declare const PAGE_W: number;
export declare const PAGE_H: number;
export declare const FILLER: string[];
export declare const RANDOM_WORDS: string[];
export declare const EVERY_PAGE: string;
export declare const ONCE: string;
export declare const NOWHERE: string;
export declare const SEARCH_VOCABULARY: Record<'once' | 'everyPage' | 'none' | 'phrase' | 'upper' | 'folded' | 'empty' | 'blank' | 'overCap' | 'atCap', string>;
export declare const QUERY_CAP: number;
export declare function rng(seed: number): () => number;
export declare function searchLayout(pages: number, seed?: number): SearchLayout;
export declare function drawSearchDocument(pdflib: unknown, layout: SearchLayout): Promise<Uint8Array>;
export declare function expectedHits(layout: SearchLayout, query: string): { page: number; item: PlantedItem }[];
