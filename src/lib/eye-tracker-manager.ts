/**
 * Eye Tracker Manager - Persistent connection in background script
 * This ensures the eye tracker connection persists regardless of popup state
 */

import { 
  createEyeTracker, 
  DeviceStatus, 
  type EyeTracker, 
  type GazeData, 
  type CalibrationResult
} from '@iris-point/eye-tracking-core'
import { eyeTrackerState } from './eyeTrackerState'

export class EyeTrackerManager {
  private static instance: EyeTrackerManager | null = null
  private tracker: EyeTracker | null = null
  private wsUrl: string = 'wss://127.0.0.1:8443'
  private isConnected: boolean = false
  private deviceStatus: DeviceStatus = DeviceStatus.DISCONNECTED
  private isCalibrated: boolean = false
  private isTracking: boolean = false
  private latestCameraFrame: { imageData: string; timestamp: number } | null = null

  private constructor() {
    this.initializeTracker()
    this.restoreStateFromStorage()
    this.setupTabListeners()
  }

  private setupTabListeners() {
    // Listen for tab changes to update cache immediately
    chrome.tabs.onActivated.addListener((activeInfo) => {
      this.activeTabId = activeInfo.tabId
      console.log('[EyeTrackerManager] Active tab changed to:', activeInfo.tabId)
    })

    // Listen for window focus changes
    chrome.windows.onFocusChanged.addListener((windowId) => {
      if (windowId !== chrome.windows.WINDOW_ID_NONE) {
        chrome.tabs.query({ active: true, windowId: windowId }, (tabs) => {
          if (tabs.length > 0 && tabs[0].id) {
            this.activeTabId = tabs[0].id
            this.cachedActiveTab = tabs[0]
          }
        })
      }
    })
  }

  static getInstance(): EyeTrackerManager {
    if (!EyeTrackerManager.instance) {
      EyeTrackerManager.instance = new EyeTrackerManager()
    }
    return EyeTrackerManager.instance
  }

  private async restoreStateFromStorage() {
    // Restore state from centralized state manager
    const state = await eyeTrackerState.getStateAsync()
    console.log('[EyeTrackerManager] Restoring state from centralized storage:', state)
    
    this.isConnected = state.isConnected
    this.isCalibrated = state.isCalibrated
    this.isTracking = state.isTracking
    this.deviceStatus = state.status
    
    if (state.isCalibrated) {
      console.log('[EyeTrackerManager] Restored calibration state: true')
    }
  }

  private initializeTracker() {
    console.log('Initializing persistent eye tracker...')
    
    this.tracker = createEyeTracker({
      wsUrl: [this.wsUrl, 'ws://127.0.0.1:9000'],
      bufferSize: 1000,
      autoConnect: false,
      autoInitialize: false,
      debug: true
    })

    // Set up event listeners
    if (this.tracker && typeof this.tracker.on === 'function') {
      this.tracker.on('statusChanged', async (status: DeviceStatus) => {
        console.log('Persistent eye tracker status:', status)
        this.deviceStatus = status
        this.isConnected = status === DeviceStatus.CONNECTED
        
        // Update centralized state
        await eyeTrackerState.setStatus(status)
        
        // Broadcast status to all tabs and popup
        this.broadcastStatus()
      })

      this.tracker.on('connected', async () => {
        console.log('Persistent eye tracker connected - initializing...')
        this.isConnected = true
        this.deviceStatus = DeviceStatus.CONNECTED
        
        // Update centralized state
        await eyeTrackerState.setConnected(true, DeviceStatus.CONNECTED)
        
        this.broadcastStatus() // Ensure status is broadcast immediately
        
        // Auto-initialize sequence
        setTimeout(() => {
          this.tracker!.initDevice(false)
          setTimeout(() => {
            this.tracker!.initLight()
            setTimeout(() => {
              this.tracker!.initCamera()
            }, 500)
          }, 500)
        }, 100)
      })
      
      this.tracker.on('disconnected', async () => {
        console.log('Persistent eye tracker disconnected')
        this.isConnected = false
        this.isCalibrated = false
        this.isTracking = false
        this.deviceStatus = DeviceStatus.DISCONNECTED
        
        // Update centralized state - this will reset calibration too
        await eyeTrackerState.setConnected(false)
        
        this.broadcastStatus() // Ensure status is broadcast immediately
      })

      this.tracker.on('gazeData', (data: GazeData) => {
        // Add timestamp for latency tracking using Date.now() for cross-context compatibility
        const timestampedData = {
          ...data,
          backgroundTimestamp: Date.now() // Use Date.now() instead of performance.now()
        }
        // Broadcast gaze data to all tabs
        this.broadcastGazeData(timestampedData)
      })

      this.tracker.on('calibrationStarted', async (data: { points: number }) => {
        console.log('Calibration started:', data)
        this.deviceStatus = DeviceStatus.CALIBRATING

        // Update centralized state
        await eyeTrackerState.setStatus(DeviceStatus.CALIBRATING)

        this.broadcastStatus()

        // Broadcast the first calibration point (top-left)
        console.log('[EyeTrackerManager] Starting calibration, showing first point at (0.1, 0.1)')
        this.broadcastCalibrationPoint({
          x: 0.1,
          y: 0.1,
          index: 0,
          total: data.points || 5
        })
      })
      
      this.tracker.on('calibrationProgress', (progress: any) => {
        console.log('Calibration progress:', progress)

        // progress.current is already the 0-based index of the point to show
        // The eye-tracking-core emits current: jsonIris.nFinishedNum
        // where nFinishedNum=0 means show first point, 1 means show second, etc.
        const pointIndex = progress.current || 0

        // Calibration points are predefined in the library
        const calibrationPoints = [
          { x: 0.1, y: 0.1 },  // Index 0: Top-left
          { x: 0.9, y: 0.1 },  // Index 1: Top-right
          { x: 0.5, y: 0.5 },  // Index 2: Center
          { x: 0.1, y: 0.9 },  // Index 3: Bottom-left
          { x: 0.9, y: 0.9 }   // Index 4: Bottom-right
        ]

        // Broadcast calibration progress
        this.broadcastCalibrationProgress({
          current: pointIndex,
          total: progress.total || 5,
          nFinishedNum: pointIndex
        })

        // Broadcast the current calibration point to show
        if (pointIndex >= 0 && pointIndex < calibrationPoints.length) {
          console.log(`[EyeTrackerManager] Showing calibration point ${pointIndex + 1} of 5 at (${calibrationPoints[pointIndex].x}, ${calibrationPoints[pointIndex].y})`)
          this.broadcastCalibrationPoint({
            x: calibrationPoints[pointIndex].x,
            y: calibrationPoints[pointIndex].y,
            index: pointIndex,
            total: calibrationPoints.length
          })
        }
      })

      this.tracker.on('calibrationComplete', async (result: CalibrationResult) => {
        console.log('[EyeTrackerManager] Calibration complete event received:', result)
        this.isCalibrated = true
        console.log('[EyeTrackerManager] Setting isCalibrated to true')
        
        // Update centralized state - this will also set tracking
        await eyeTrackerState.setCalibrated(true)
        
        // Start tracking automatically after calibration
        if (this.tracker) {
          console.log('[EyeTrackerManager] Starting tracking after calibration...')
          this.tracker.startTracking()
          this.deviceStatus = DeviceStatus.TRACKING
          this.isTracking = true
          console.log('[EyeTrackerManager] Tracking started successfully')
          
          // Update centralized state
          await eyeTrackerState.setTracking(true)
          await eyeTrackerState.setStatus(DeviceStatus.TRACKING)
        }
        
        this.broadcastStatus() // Update status with calibration info
        this.broadcastCalibrationComplete(result)
      })

      this.tracker.on('cameraFrame', (frame: { imageData: string; timestamp: number }) => {
        // Cache the latest frame for popup requests
        this.latestCameraFrame = frame
        this.broadcastCameraFrame(frame)
      })
    }
  }

  async connect(): Promise<void> {
    if (!this.tracker) {
      throw new Error('Eye tracker not initialized')
    }

    try {
      await this.tracker.connect()
      console.log('Persistent eye tracker connected successfully')
    } catch (error) {
      console.error('Failed to connect persistent eye tracker:', error)
      throw error
    }
  }

  async disconnect(): Promise<void> {
    if (this.tracker) {
      this.tracker.disconnect()
      console.log('Persistent eye tracker disconnected')
    }
    
    // Ensure state is reset
    this.isConnected = false
    this.isCalibrated = false
    this.isTracking = false
    this.deviceStatus = DeviceStatus.DISCONNECTED
    this.latestCameraFrame = null
    
    // Update centralized state - this will handle all state resets
    await eyeTrackerState.setConnected(false)
    
    // Broadcast the disconnected status
    this.broadcastStatus()
  }

  startCalibration(): void {
    if (this.tracker && this.isConnected) {
      this.tracker.startCalibration()
    } else {
      throw new Error('Eye tracker not connected')
    }
  }

  async cancelCalibration(): Promise<void> {
    if (this.tracker) {
      // Call the tracker's stopCalibration method (not cancelCalibration)
      // This will properly reset the tracker's calibration state and emit 'calibrationCancelled'
      if (typeof (this.tracker as any).stopCalibration === 'function') {
        console.log('[EyeTrackerManager] Calling tracker.stopCalibration()')
        ;(this.tracker as any).stopCalibration()
      } else {
        console.warn('[EyeTrackerManager] stopCalibration method not found on tracker')
      }
      
      // Reset calibration state
      this.isCalibrated = false
      this.deviceStatus = DeviceStatus.CONNECTED
      
      // Update centralized state
      await eyeTrackerState.setCalibrated(false)
      await eyeTrackerState.setStatus(DeviceStatus.CONNECTED)
      
      // Broadcast the status change
      this.broadcastStatus()
      
      console.log('Calibration cancelled and tracker state reset')
    }
  }

  getStatus(): DeviceStatus {
    return this.deviceStatus
  }

  isTrackerConnected(): boolean {
    return this.isConnected && this.tracker?.isConnected() || false
  }

  setWsUrl(url: string): void {
    if (url !== this.wsUrl) {
      this.wsUrl = url
      this.disconnect()
      this.initializeTracker()
    }
  }

  getLatestCameraFrame(): { imageData: string; timestamp: number } | null {
    return this.latestCameraFrame
  }

  isCalibrationComplete(): boolean {
    // Don't rely on in-memory flag which can be reset on disconnect
    // Instead, check if we have a valid calibration in storage
    // This is synchronous for now but should be made async in future
    return this.isCalibrated
  }

  setCalibrationState(calibrated: boolean): void {
    this.isCalibrated = calibrated
  }

  isCurrentlyTracking(): boolean {
    return this.isTracking
  }

  private broadcastStatus(): void {
    // Send to all tabs
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        if (tab.id) {
          chrome.tabs.sendMessage(tab.id, {
            type: 'EYE_TRACKER_STATUS',
            status: this.deviceStatus,
            isConnected: this.isConnected,
            isCalibrated: this.isCalibrated,
            isTracking: this.isTracking
          }).catch(() => {
            // Ignore errors for tabs without content script
          })
        }
      })
    })

    // Save comprehensive status to storage for popup to read
    chrome.storage.local.set({
      eyeTrackerStatus: this.deviceStatus,
      eyeTrackerConnected: this.isConnected,
      eyeTrackerCalibrated: this.isCalibrated,
      eyeTrackerTracking: this.isTracking,
      eyeTrackerLastUpdate: Date.now()
    })
  }

  // Cache the active tab to avoid repeated queries
  private activeTabId: number | null = null
  private lastActiveTabQuery: number = 0
  private cachedActiveTab: chrome.tabs.Tab | null = null
  private gazeDataQueue: GazeData[] = []
  private isSending: boolean = false

  private broadcastGazeData(data: GazeData): void {
    // OPTIMIZED: Direct send to cached tab, minimal overhead

    // If we don't have a cached tab, get it once
    if (!this.activeTabId) {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs.length > 0 && tabs[0].id) {
          this.activeTabId = tabs[0].id
          this.cachedActiveTab = tabs[0]

          // Send immediately to newly found tab
          this.sendToTab(this.activeTabId, data)
        }
      })
      return
    }

    // Send directly to cached tab - no querying, no delays
    this.sendToTab(this.activeTabId, data)

    // Periodically refresh the active tab (every 500ms)
    const now = Date.now()
    if (now - this.lastActiveTabQuery > 500) {
      this.lastActiveTabQuery = now
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs.length > 0 && tabs[0].id) {
          this.activeTabId = tabs[0].id
          this.cachedActiveTab = tabs[0]
        }
      })
    }
  }

  private sendToTab(tabId: number, data: GazeData): void {
    // Direct send with no error handling for speed
    try {
      chrome.tabs.sendMessage(tabId, {
        type: 'GAZE_DATA',
        data: data
      }, () => {
        // Chrome runtime error check
        if (chrome.runtime.lastError) {
          // Tab might be closed or not ready, reset cache
          this.activeTabId = null
          this.cachedActiveTab = null
        }
      })
    } catch (e) {
      // Reset cache on error
      this.activeTabId = null
      this.cachedActiveTab = null
    }
  }

  private broadcastCalibrationProgress(progress: { current: number; total: number; nFinishedNum?: number }): void {
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        if (tab.id) {
          chrome.tabs.sendMessage(tab.id, {
            type: 'CALIBRATION_PROGRESS',
            current: progress.nFinishedNum || progress.current,
            total: progress.total
          }).catch(() => {
            // Ignore errors
          })
        }
      })
    })
  }
  
  private broadcastCalibrationPoint(point: { x: number; y: number; index: number; total: number }): void {
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        if (tab.id) {
          chrome.tabs.sendMessage(tab.id, {
            type: 'CALIBRATION_POINT',
            point
          }).catch(() => {
            // Ignore errors
          })
        }
      })
    })
  }

  private broadcastCalibrationComplete(result: CalibrationResult): void {
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        if (tab.id) {
          chrome.tabs.sendMessage(tab.id, {
            type: 'CALIBRATION_COMPLETE',
            result: result
          }).catch(() => {
            // Ignore errors
          })
        }
      })
    })
  }

  private broadcastCameraFrame(frame: { imageData: string; timestamp: number }): void {
    // Send to all tabs
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        if (tab.id) {
          chrome.tabs.sendMessage(tab.id, {
            type: 'CAMERA_FRAME',
            frame: frame
          }).catch(() => {
            // Ignore errors
          })
        }
      })
    })
    
    // Send to popup if open
    chrome.runtime.sendMessage({
      type: 'CAMERA_FRAME',
      frame: frame
    }).catch(() => {
      // Ignore if popup not open
    })
  }
}
