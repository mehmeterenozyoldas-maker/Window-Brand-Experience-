export interface HeadPosition {
  hasFace: boolean;
  x: number;
  y: number;
  z: number;
}

export interface HandLandmark {
  x: number;
  y: number;
  z: number;
}

export interface BioData {
  head: HeadPosition;
  hands: HandLandmark[][]; // Array of hands, each containing landmarks
}

export interface TrackingCallbacks {
  onStatus: (msg: string) => void;
}

// MediaPipe globals
declare global {
  interface Window {
    FaceMesh: any;
    // For manual manual usage if needed, though we access FaceMesh class directly
  }
}