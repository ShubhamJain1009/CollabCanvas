export type StickyColor = '#fef08a' | '#a5f3fc' | '#bbf7d0' | '#fbcfe8';

export type CanvasElement =
  | {
      id: string;
      type: 'sticky';
      x: number;
      y: number;
      w: number;
      h: number;
      text: string;
      color: StickyColor;
      updatedAt: number;
    }
  | {
      id: string;
      type: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      label: string;
      color: string;
      updatedAt: number;
    }
  | {
      id: string;
      type: 'pen';
      points: { x: number; y: number }[];
      color: string;
      strokeWidth: number;
      updatedAt: number;
    }
  | {
      id: string;
      type: 'arrow';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      updatedAt: number;
    };

export interface CanvasPeer {
  clientId: string;
  name: string;
  color: string;
  cursor?: { x: number; y: number };
}

export type ClientCanvasMsg =
  | { type: 'JOIN'; roomId: string; peer: CanvasPeer }
  | { type: 'CURSOR'; roomId: string; clientId: string; x: number; y: number }
  | { type: 'UPSERT'; roomId: string; elements: CanvasElement[] }
  | { type: 'DELETE'; roomId: string; ids: string[] };

export type ServerCanvasMsg =
  | { type: 'SNAPSHOT'; elements: CanvasElement[]; peers: CanvasPeer[] }
  | { type: 'PEER_JOINED'; peer: CanvasPeer }
  | { type: 'PEER_LEFT'; clientId: string }
  | { type: 'CURSOR'; clientId: string; x: number; y: number }
  | { type: 'UPSERT'; elements: CanvasElement[] }
  | { type: 'DELETE'; ids: string[] };
