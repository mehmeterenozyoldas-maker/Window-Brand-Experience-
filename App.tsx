import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import { BioTracker } from './services/tracking';
import { createSpatialEnvironment, updateHandWeb } from './utils/room';
import { BioData } from './types';

// --- Constants ---
const SCREEN_WIDTH_UNITS = 10;
const SCREEN_HEIGHT_UNITS = 6.25; 
const DEFAULT_USER_DISTANCE = 12.0;

type InputMode = 'MOUSE' | 'CAMERA';

const createDefaultTexture = () => {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;
  
  // Dark Background
  ctx.fillStyle = '#050505';
  ctx.fillRect(0, 0, 1024, 1024);
  
  // Cyberpunk Grid
  ctx.strokeStyle = '#00f3ff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  const step = 64;
  for(let i=0; i<=1024; i+=step) {
    ctx.moveTo(i, 0); ctx.lineTo(i, 1024);
    ctx.moveTo(0, i); ctx.lineTo(1024, i);
  }
  ctx.stroke();

  // Random Data Blocks
  ctx.fillStyle = 'rgba(0, 243, 255, 0.1)';
  for(let i=0; i<20; i++) {
      const x = Math.floor(Math.random() * (1024/step)) * step;
      const y = Math.floor(Math.random() * (1024/step)) * step;
      ctx.fillRect(x, y, step, step);
  }

  // Text Overlay
  ctx.font = 'bold 60px monospace';
  ctx.fillStyle = '#00f3ff';
  ctx.textAlign = 'center';
  ctx.shadowColor = '#00f3ff';
  ctx.shadowBlur = 15;
  ctx.fillText('STANDBY MODE', 512, 500);
  
  ctx.shadowBlur = 0;
  ctx.font = '30px monospace';
  ctx.fillStyle = 'rgba(0, 243, 255, 0.7)';
  ctx.fillText('AWAITING VISUAL UPLINK...', 512, 550);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const App: React.FC = () => {
  // --- Refs ---
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camVideoRef = useRef<HTMLVideoElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  
  const trackerRef = useRef<BioTracker | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const composerRef = useRef<EffectComposer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const roomObjectsRef = useRef<any>(null); // Holds refs to cage, grid, etc
  const textureRef = useRef<THREE.Texture | null>(null);
  const lightRef = useRef<THREE.PointLight | null>(null);
  const frameIdRef = useRef<number>(0);
  
  // Audio Refs
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const dataArrayRef = useRef<Uint8Array | null>(null);

  // Recording Refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  // Interaction State
  const headPosRef = useRef<{ x: number; y: number; z: number }>({ x: 0, y: 0, z: DEFAULT_USER_DISTANCE });
  const mouseRef = useRef<{ x: number, y: number }>({ x: 0.5, y: 0.5 }); // Normalized 0..1
  
  const [status, setStatus] = useState("Initializing...");
  const [inputMode, setInputMode] = useState<InputMode>('MOUSE'); // Default to Mouse for reliability
  const [useScreenCapture, setUseScreenCapture] = useState(false);
  const [isCalibrated, setIsCalibrated] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  // --- Audio Setup ---
  const setupAudio = async (stream: MediaStream) => {
    if (audioContextRef.current) return; // Already setup

    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioContextClass();
      audioContextRef.current = ctx;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64; // Low resolution for punchy bass detection
      analyserRef.current = analyser;
      dataArrayRef.current = new Uint8Array(analyser.frequencyBinCount);

      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
    } catch (e) {
      console.warn("Audio Context Failed", e);
    }
  };

  const applyTextureToScene = useCallback((newTexture: THREE.Texture) => {
    if (!sceneRef.current) return;

    if (textureRef.current) textureRef.current.dispose();
    textureRef.current = newTexture;

    // Rebuild Scene (to apply new texture to walls)
    if (roomObjectsRef.current) {
        sceneRef.current.remove(roomObjectsRef.current.group);
    }
    roomObjectsRef.current = createSpatialEnvironment(newTexture);
    sceneRef.current.add(roomObjectsRef.current.group);
  }, []);

  const updateTextureSource = useCallback((source: HTMLVideoElement) => {
    const newTexture = new THREE.VideoTexture(source);
    newTexture.colorSpace = THREE.SRGBColorSpace;
    applyTextureToScene(newTexture);

    // Try to hook audio from the new source
    const stream = source.srcObject as MediaStream;
    if (stream && stream.getAudioTracks().length > 0) {
       setupAudio(stream);
    }
  }, [applyTextureToScene]);

  const enableScreenCapture = async () => {
    if (!screenVideoRef.current || !camVideoRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 60 },
        audio: true 
      });
      screenVideoRef.current.srcObject = stream;
      await screenVideoRef.current.play();

      stream.getVideoTracks()[0].onended = () => disableScreenCapture();

      updateTextureSource(screenVideoRef.current);
      setUseScreenCapture(true);
      setStatus(">> SOURCE: EXTERNAL DISPLAY");
    } catch (err) {
      setStatus("!! ACCESS DENIED !!");
      setUseScreenCapture(false);
    }
  };

  const disableScreenCapture = useCallback(() => {
    if (!screenVideoRef.current || !camVideoRef.current) return;
    const stream = screenVideoRef.current.srcObject as MediaStream;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    screenVideoRef.current.srcObject = null;

    // Revert to camera if active, otherwise default
    if (inputMode === 'CAMERA' && camVideoRef.current.srcObject) {
       updateTextureSource(camVideoRef.current);
       setStatus(">> SOURCE: BIOMETRIC FEED");
    } else {
       applyTextureToScene(createDefaultTexture());
       setStatus(">> SOURCE: STANDBY");
    }
    setUseScreenCapture(false);
  }, [updateTextureSource, applyTextureToScene, inputMode]);

  const toggleScreenCapture = () => useScreenCapture ? disableScreenCapture() : enableScreenCapture();

  const handleCalibrate = () => {
    trackerRef.current?.calibrate();
    setIsCalibrated(true);
    setStatus(">> CALIBRATION: LOCKED");
  };
  
  const handleReset = () => {
    trackerRef.current?.reset();
    setIsCalibrated(false);
    setStatus(">> SENSOR RESET");
  };

  const toggleInputMode = () => {
    if (inputMode === 'MOUSE') {
      setInputMode('CAMERA');
      setStatus(">> INPUT: BIO-TRACKING");
      // Tracker init is handled in useEffect when mode changes
    } else {
      setInputMode('MOUSE');
      setStatus(">> INPUT: POINTER INTERACTION");
      // Stop camera handled in useEffect cleanup or mode change
      applyTextureToScene(createDefaultTexture());
    }
  };

  // --- Recording Logic ---
  const toggleRecording = () => {
    if (isRecording) {
      // Stop Recording
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      setStatus(">> RECORDING COMPLETED");
    } else {
      // Start Recording
      if (!canvasRef.current) return;
      
      const canvas = canvasRef.current as any; // Cast for captureStream support check
      // Check browser support
      if (typeof canvas.captureStream !== 'function') {
        setStatus("!! REC ERROR: BROWSER UNSUPPORTED");
        return;
      }

      recordedChunksRef.current = [];
      // Capture at 30 FPS for standard video
      const stream = canvas.captureStream(30);
      
      // Prefer VP9 for quality, fallback to standard webm
      let options = { mimeType: 'video/webm;codecs=vp9' };
      if (!MediaRecorder.isTypeSupported(options.mimeType)) {
        options = { mimeType: 'video/webm' };
      }

      try {
        const recorder = new MediaRecorder(stream, options);

        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            recordedChunksRef.current.push(event.data);
          }
        };

        recorder.onstop = () => {
          const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
          const url = URL.createObjectURL(blob);
          
          // Auto-download
          const a = document.createElement('a');
          a.style.display = 'none';
          a.href = url;
          a.download = `InfiniteDepth_${Date.now()}.webm`;
          document.body.appendChild(a);
          a.click();
          
          setTimeout(() => {
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
          }, 100);
        };

        recorder.start();
        mediaRecorderRef.current = recorder;
        setIsRecording(true);
        setStatus(">> RECORDING ACTIVE [REC]");
      } catch (e) {
        console.error("Recording failed", e);
        setStatus("!! REC INITIALIZATION FAILED");
      }
    }
  };

  // --- Video Play Listener ---
  useEffect(() => {
     const video = camVideoRef.current;
     if (!video) return;

     const onPlay = () => {
         if (inputMode === 'CAMERA' && !useScreenCapture) {
             updateTextureSource(video);
         }
     };
     video.addEventListener('play', onPlay);
     return () => video.removeEventListener('play', onPlay);
  }, [inputMode, useScreenCapture, updateTextureSource]);

  // --- Mouse Listeners ---
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      mouseRef.current = {
        x: e.clientX / window.innerWidth,
        y: e.clientY / window.innerHeight
      };
    };
    const onTouch = (e: TouchEvent) => {
      if(e.touches.length > 0) {
        mouseRef.current = {
            x: e.touches[0].clientX / window.innerWidth,
            y: e.touches[0].clientY / window.innerHeight
        }
      }
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onTouch);
    return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('touchmove', onTouch);
    };
  }, []);

  useEffect(() => {
    if (!canvasRef.current || !camVideoRef.current) return;

    const width = window.innerWidth;
    const height = window.innerHeight;

    // 1. Renderer
    const renderer = new THREE.WebGLRenderer({ 
      canvas: canvasRef.current, 
      antialias: false, 
      powerPreference: "high-performance"
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ReinhardToneMapping;
    rendererRef.current = renderer;

    // 2. Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x020202);
    scene.fog = new THREE.FogExp2(0x020202, 0.03);
    sceneRef.current = scene;

    // 3. Camera
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
    camera.position.set(0, 0, DEFAULT_USER_DISTANCE);
    cameraRef.current = camera;

    // 4. Lights
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.1);
    scene.add(ambientLight);
    
    const headLight = new THREE.PointLight(0x00f3ff, 2, 25);
    scene.add(headLight);
    lightRef.current = headLight;

    // 5. Objects
    // Start with Default Texture (Standby)
    const texture = createDefaultTexture();
    textureRef.current = texture;
    
    const roomObjs = createSpatialEnvironment(texture);
    roomObjectsRef.current = roomObjs;
    scene.add(roomObjs.group);

    // 6. Post-Processing
    const composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(scene, camera);
    composer.addPass(renderPass);

    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      1.5, // Strength
      0.4, // Radius
      0.85 // Threshold
    );
    composer.addPass(bloomPass);
    composerRef.current = composer;

    // 7. Tracker
    const tracker = new BioTracker(camVideoRef.current, {
      onStatus: (msg) => {
          // Only update status if we are still in CAMERA mode (prevents race conditions)
          setStatus((prev) => inputMode === 'CAMERA' || msg.includes("MOUSE") ? msg : prev);
      }
    });
    trackerRef.current = tracker;
    
    if (inputMode === 'CAMERA') {
        tracker.init().then((success) => {
            if (success) {
                const stream = camVideoRef.current?.srcObject as MediaStream;
                if(stream) setupAudio(stream);
            } else {
                // Init failed (device not found, etc)
                // Wait briefly so user sees the error message from tracker, then revert
                setTimeout(() => {
                    setInputMode('MOUSE');
                    applyTextureToScene(createDefaultTexture());
                }, 3000);
            }
        });
    } else {
        setStatus(">> READY: MOUSE MODE");
    }

    // 8. Animation Loop
    const animate = () => {
      frameIdRef.current = requestAnimationFrame(animate);
      if (!trackerRef.current || !cameraRef.current || !rendererRef.current || !composerRef.current) return;

      // --- A. Data Acquisition ---
      let bass = 0;
      if (analyserRef.current && dataArrayRef.current) {
        analyserRef.current.getByteFrequencyData(dataArrayRef.current);
        bass = dataArrayRef.current.slice(0, 5).reduce((a, b) => a + b, 0) / 5;
        bass = bass / 255; 
      }

      // Determine Head Position & Hand Data based on Mode
      let targetX = 0;
      let targetY = 0; 
      let targetZ = DEFAULT_USER_DISTANCE;
      let handData: any[] = [];

      if (inputMode === 'CAMERA') {
          const bioData: BioData = trackerRef.current.get();
          const h = bioData.head;
          targetX = h.hasFace ? h.x * 5.0 : 0;
          targetY = h.hasFace ? h.y * 3.0 : 0; 
          targetZ = h.hasFace ? DEFAULT_USER_DISTANCE + (h.z * 5.0) : DEFAULT_USER_DISTANCE;
          handData = bioData.hands;
      } else {
          // MOUSE MODE
          // Map mouse 0..1 to -1..1
          const mx = (mouseRef.current.x - 0.5) * 2;
          const my = -(mouseRef.current.y - 0.5) * 2; // Invert Y for 3D coords

          // Parallax Logic
          targetX = mx * 4.0; 
          targetY = my * 2.5; 
          targetZ = DEFAULT_USER_DISTANCE - 2.0;

          // Simulate Hand Data
          const fakeHand = new Array(21).fill(null).map((_, i) => {
              const jitterX = (Math.random() - 0.5) * 0.05;
              const jitterY = (Math.random() - 0.5) * 0.05;
              return {
                  x: mouseRef.current.x + jitterX,
                  y: mouseRef.current.y + jitterY,
                  z: 0
              };
          });
          handData = [fakeHand];
      }

      // --- B. Smoothing ---
      const lerpFactor = 0.1;
      headPosRef.current.x += (targetX - headPosRef.current.x) * lerpFactor;
      headPosRef.current.y += (targetY - headPosRef.current.y) * lerpFactor;
      headPosRef.current.z += (targetZ - headPosRef.current.z) * lerpFactor;

      const px = headPosRef.current.x;
      const py = headPosRef.current.y;
      const pz = Math.max(0.5, headPosRef.current.z);

      // --- C. Environment Logic ---
      if (roomObjectsRef.current) {
          const { floorGrid, cage, particles, webMesh } = roomObjectsRef.current;
          
          // Breathing / Zoom
          const zoomDiff = DEFAULT_USER_DISTANCE - pz;
          let zoomScale = 1.0 + (zoomDiff * 0.03);
          zoomScale = Math.max(0.5, Math.min(2.0, zoomScale));

          if (cage) {
             cage.scale.setScalar(zoomScale);
             cage.material.opacity = 0.3 + (bass * 0.4); 
          }
          if (floorGrid) {
            floorGrid.scale.set(zoomScale, 1, zoomScale * (12/10)); 
            floorGrid.material.color.setHSL(0.5 + (bass * 0.2), 1, 0.5); 
          }

          // Particles
          if (particles && particles.userData.originalPositions) {
            particles.scale.setScalar(zoomScale);
            const positions = particles.geometry.attributes.position.array;
            const originals = particles.userData.originalPositions;
            const count = originals.length / 3;
            const time = Date.now() * 0.002;
            const scatterStrength = bass * 3.5;

            for(let i=0; i<count; i++) {
                const ix = i*3;
                const iy = i*3+1;
                const iz = i*3+2;
                
                const ox = originals[ix];
                const oy = originals[iy];
                const oz = originals[iz];

                const nX = Math.sin(time + i) * scatterStrength;
                const nY = Math.cos(time + i * 1.1) * scatterStrength;
                const nZ = Math.sin(time + i * 0.7) * scatterStrength;

                const dx = ox - px;
                const dy = oy - py;
                const dist = Math.sqrt(dx*dx + dy*dy);
                
                let pushX = 0, pushY = 0;
                const pushRadius = 5.0;
                
                if (dist < pushRadius) {
                    const force = (1 - dist/pushRadius) * 0.8;
                    pushX = (dx / dist) * force;
                    pushY = (dy / dist) * force;
                }

                positions[ix] = ox + nX + pushX;
                positions[iy] = oy + nY + pushY;
                positions[iz] = oz + nZ;
            }
            particles.geometry.attributes.position.needsUpdate = true;
          }

          // Hand Web Logic
          if (webMesh) {
             updateHandWeb(webMesh, handData, SCREEN_WIDTH_UNITS, SCREEN_HEIGHT_UNITS);
          }
      }

      // --- D. Camera Update ---
      cameraRef.current.position.set(px, py, pz);
      cameraRef.current.rotation.set(0, 0, 0);
      cameraRef.current.updateMatrixWorld();

      if (lightRef.current) lightRef.current.position.set(px, py, pz);

      const near = 0.1;
      const screenHalfW = SCREEN_WIDTH_UNITS / 2.0;
      const screenHalfH = SCREEN_HEIGHT_UNITS / 2.0;
      const ratio = near / pz; 
      const left   = (-screenHalfW - px) * ratio;
      const right  = ( screenHalfW - px) * ratio;
      const top    = ( screenHalfH - py) * ratio;
      const bottom = (-screenHalfH - py) * ratio;

      cameraRef.current.projectionMatrix.makePerspective(left, right, top, bottom, near, 100);

      composerRef.current.render();
    };
    
    animate();

    const handleResize = () => {
      if (!rendererRef.current || !composerRef.current) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      rendererRef.current.setSize(w, h, false);
      composerRef.current.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      cancelAnimationFrame(frameIdRef.current);
      tracker.stop();
      renderer.dispose();
      texture.dispose();
      audioContextRef.current?.close();
    };
  }, [inputMode]); // Re-run effect if inputMode changes to re-init tracker appropriately

  return (
    <div className="relative w-screen h-screen bg-black overflow-hidden font-sans selection:bg-neon-blue">
      
      <video ref={camVideoRef} className="hidden" autoPlay playsInline muted={true} />
      <video ref={screenVideoRef} className="hidden" autoPlay playsInline muted={false} />

      <canvas ref={canvasRef} className="block w-full h-full" />

      {/* 2030 HUD */}
      <div className="fixed top-0 left-0 p-6 z-10 pointer-events-none">
        <div className="backdrop-blur-md bg-black/40 border-l-2 border-neon-blue pl-4 py-2 rounded-r-lg">
          <h1 className="text-2xl font-bold text-white tracking-widest uppercase mb-1 drop-shadow-[0_0_10px_rgba(0,243,255,0.8)]">
            Infinite<span className="text-neon-blue">Depth</span>
          </h1>
          <div className="text-xs font-mono text-neon-pink uppercase tracking-widest animate-pulse">
            {status}
          </div>
        </div>

        <div className="mt-8 pointer-events-auto space-y-2 w-64 font-mono text-xs">
          <HUDButton 
            onClick={toggleInputMode} 
            label={inputMode === 'MOUSE' ? "INPUT: MOUSE [ACTIVE]" : "INPUT: CAMERA [ACTIVE]"} 
            active={true}
            color={inputMode === 'MOUSE' ? 'text-neon-purple border-neon-purple' : 'text-neon-blue border-neon-blue'}
          />
          
          {inputMode === 'CAMERA' && (
            <>
              <HUDButton onClick={handleCalibrate} label="INIT_CALIBRATION [C]" active={isCalibrated} />
              <HUDButton onClick={handleReset} label="RESET_SENSOR [R]" />
            </>
          )}

          <HUDButton onClick={toggleScreenCapture} label={useScreenCapture ? "SOURCE: EXT_DISPLAY" : "SOURCE: DEFAULT"} active={useScreenCapture} />

          <HUDButton 
            onClick={toggleRecording} 
            label={isRecording ? "STOP RECORDING [■]" : "START RECORDING [●]"} 
            active={isRecording}
            color={isRecording ? 'text-red-500 border-red-500 animate-pulse' : 'text-neon-blue border-neon-blue'}
          />
          
          <div className="px-3 py-2 text-gray-500 italic border border-transparent">
             {inputMode === 'MOUSE' ? "* Move cursor to rotate view" : "* Raise hands to activate web"}
          </div>
        </div>
      </div>
    </div>
  );
};

interface ButtonProps {
    onClick: () => void;
    label: string;
    active?: boolean;
    color?: string;
}

const HUDButton: React.FC<ButtonProps> = ({ onClick, label, active, color }) => {
    const activeClass = color || 'text-neon-blue border-neon-blue';
    return (
        <button
            onClick={onClick}
            className={`
            w-full text-left px-3 py-2 border transition-all duration-100 uppercase tracking-wider
            ${active 
                ? `bg-white/10 ${activeClass} shadow-[0_0_10px_rgba(255,255,255,0.1)]` 
                : 'bg-transparent border-white/10 text-gray-400 hover:border-white/40 hover:text-white hover:bg-white/5'
            }
            `}
        >
            {label}
        </button>
    );
};

export default App;