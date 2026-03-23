import { BioData, HeadPosition, HandLandmark, TrackingCallbacks } from "../types";

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

export class BioTracker {
  video: HTMLVideoElement;
  callbacks: TrackingCallbacks;
  
  faceMesh: any = null;

  // State
  latestHead: HeadPosition = { hasFace: false, x: 0, y: 0, z: 0 };
  latestHands: HandLandmark[][] = []; 

  calibrated = false;
  neutralHead = { x: 0, y: 0, z: 0 };
  
  // Smoothing for head
  smoothingAlpha = 0.18;
  smoothHead = { x: 0, y: 0, z: 0 };
  
  isRunning = false;
  loopId = 0;

  constructor(videoEl: HTMLVideoElement, callbacks: TrackingCallbacks) {
    this.video = videoEl;
    this.callbacks = callbacks;
  }

  async init(): Promise<boolean> {
    if (this.isRunning) return true;
    
    // Safety check for browser support
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.callbacks.onStatus("Err: Browser API Missing");
        return false;
    }

    try {
      // 1. Setup Camera with Fallback Logic (Robust)
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
            video: { 
                facingMode: 'user',
                width: { ideal: 640 }, 
                height: { ideal: 480 } 
            },
            audio: false 
        });
      } catch (err) {
        console.warn("Optimal camera constraints failed, attempting fallback...", err);
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch (finalErr) {
            console.error("Camera fallback failed:", finalErr);
            throw finalErr;
        }
      }

      this.video.srcObject = stream;
      this.video.muted = true;
      
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
            if (this.video.readyState >= 2) resolve();
            else reject(new Error("Video load timeout"));
        }, 3000);

        this.video.onloadedmetadata = () => {
            clearTimeout(timeout);
            this.video.play()
                .then(() => resolve())
                .catch((e) => {
                     // Auto-play sometimes rejected, but if readyState is OK we proceed
                     if(this.video.readyState >= 2) resolve();
                     else reject(e);
                });
        };
      });

      // 2. Init MediaPipe FaceMesh
      if (window.FaceMesh) {
        this.callbacks.onStatus("Loading AI Model...");
        
        this.faceMesh = new window.FaceMesh({
            locateFile: (file: string) => {
                return `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`;
            }
        });

        this.faceMesh.setOptions({
            maxNumFaces: 1,
            refineLandmarks: true,
            minDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5
        });

        this.faceMesh.onResults((results: any) => this.onResults(results));
        
        // Warm up / Start Loop
        await this.faceMesh.initialize();
        this.callbacks.onStatus("Bio-Tracking Active.");
        
        this.isRunning = true;
        this.processVideo();
        return true;

      } else {
        this.callbacks.onStatus("Error: MediaPipe library missing.");
        return false;
      }

    } catch (e) {
      console.error("Tracker Init Error:", e);
      let msg = (e as Error).message || "Unknown Error";
      const name = (e as Error).name;
      
      if (name === 'NotFoundError' || msg.includes("device not found")) msg = "No Camera Device Found";
      else if (name === 'NotAllowedError') msg = "Camera Permission Denied";
      
      this.callbacks.onStatus("Error: " + msg);
      return false;
    }
  }

  processVideo = async () => {
    if (!this.isRunning || !this.video) return;

    if (this.video.readyState >= 2) {
        try {
            await this.faceMesh.send({image: this.video});
        } catch (e) {
            console.warn("FaceMesh send error (skipping frame):", e);
        }
    }
    
    // Loop
    if (this.isRunning) {
        this.loopId = requestAnimationFrame(this.processVideo);
    }
  }

  stop() {
    this.isRunning = false;
    cancelAnimationFrame(this.loopId);
    
    if (this.video.srcObject) {
        const stream = this.video.srcObject as MediaStream;
        stream.getTracks().forEach(track => track.stop());
        this.video.srcObject = null;
    }
    if (this.faceMesh) {
        this.faceMesh.close();
        this.faceMesh = null;
    }
  }

  calibrate() {
    if (!this.latestHead.hasFace) {
        this.callbacks.onStatus("Calibrate: No Face");
        return;
    }
    this.neutralHead = { x: this.latestHead.x, y: this.latestHead.y, z: this.latestHead.z };
    this.calibrated = true;
    this.callbacks.onStatus("Zero-Point Calibrated.");
  }

  reset() {
    this.calibrated = false;
    this.neutralHead = { x: 0, y: 0, z: 0 };
    this.smoothHead = { x: 0, y: 0, z: 0 };
    this.callbacks.onStatus("Sensors Reset.");
  }

  get(): BioData {
    // --- Process Head ---
    let x = this.latestHead.x;
    let y = this.latestHead.y;
    let z = this.latestHead.z;
    
    if (this.calibrated) {
      x -= this.neutralHead.x;
      y -= this.neutralHead.y;
      z -= this.neutralHead.z;
    }

    // EMA smoothing for head
    const a = this.smoothingAlpha;
    this.smoothHead.x = (1 - a) * this.smoothHead.x + a * x;
    this.smoothHead.y = (1 - a) * this.smoothHead.y + a * y;
    this.smoothHead.z = (1 - a) * this.smoothHead.z + a * z;

    const headData: HeadPosition = {
      hasFace: this.latestHead.hasFace,
      x: this.smoothHead.x,
      y: this.smoothHead.y,
      z: this.smoothHead.z
    };

    return {
      head: headData,
      hands: this.latestHands 
    };
  }

  onResults(results: any) {
    if (!results.multiFaceLandmarks || results.multiFaceLandmarks.length === 0) {
      this.latestHead.hasFace = false;
      return;
    }

    const landmarks = results.multiFaceLandmarks[0];
    const width = this.video.videoWidth || 640;
    const height = this.video.videoHeight || 480;

    // MediaPipe landmarks are normalized [0.0, 1.0]
    // Nose tip: 1
    // Left Eye: 33
    // Right Eye: 263
    
    const nose = landmarks[1];
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];

    if (nose && leftEye && rightEye) {
        // X: 0..1 -> -1..1 (flipped because webcam is mirrored usually)
        // We actually flip the calculation: (0.5 - val) if mirrored, or (val - 0.5)
        // Let's assume user sees mirror image. Moving head right -> x increases.
        const x = (nose.x - 0.5) * 2; 
        const y = -(nose.y - 0.5) * 2; // Y up

        // Z Estimation
        // Distance between eyes in normalized space
        const dx = leftEye.x - rightEye.x;
        const dy = leftEye.y - rightEye.y;
        const eyeDist = Math.sqrt(dx*dx + dy*dy);
        
        // eyeDist large = Close to camera (Z small/negative)
        // eyeDist small = Far from camera (Z large/positive)
        // Base dist approx 0.15?
        const z = (0.15 - eyeDist) * 8.0; 

        // Important: MediaPipe X is often reversed compared to ML5/Tensorflow logic depending on "flipped" config.
        // If we want mirror behavior: moving head left (user's physical left) -> screen left.
        
        this.latestHead = {
            hasFace: true,
            x: clamp(-x, -1.5, 1.5), // Invert X for mirror feel
            y: clamp(y, -1.5, 1.5),
            z: clamp(z, -2.0, 2.0)
        };
    }
  }
}