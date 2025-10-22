/**
 * Screen to Viewport Mapper
 * Based on proven calibration approach using mouse movement
 * Maps normalized screen coordinates (0-1) to viewport coordinates
 */

export interface MappedCoordinates {
  clientX: number
  clientY: number
  pageX: number
  pageY: number
  viewport01: { x: number; y: number }
  calibrated: boolean
  inViewport: boolean
}

export class ScreenToViewportMapper {
  private dx: number | null = null
  private dy: number | null = null
  private needsRecal: boolean = true
  private lastScreenXY: { x: number; y: number }
  private lastDPR: number
  private lastScreenWH: { w: number; h: number }
  private posTimer: number | null = null
  private calibrationListener: ((e: MouseEvent) => void) | null = null

  constructor() {
    this.lastScreenXY = {
      x: window.screenX ?? window.screenLeft ?? 0,
      y: window.screenY ?? window.screenTop ?? 0
    }
    this.lastDPR = window.devicePixelRatio
    this.lastScreenWH = { w: screen.width, h: screen.height }

    this.armCalibration()
    this.watchChanges()
    this.startPositionPoll()
    this.tryMultiScreen()
  }

  private handlePointerMove = (e: MouseEvent) => {
    // Calculate the translation offset between screen and client coordinates
    // This gives us the exact browser chrome offset in CSS pixels
    this.dx = e.clientX - e.screenX
    this.dy = e.clientY - e.screenY
    this.needsRecal = false

    console.log('[ScreenToViewportMapper] Calibrated with mouse:', {
      dx: this.dx,
      dy: this.dy,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.screenX,
      screenY: e.screenY
    })
  }

  private armCalibration() {
    // Remove any existing listener
    if (this.calibrationListener) {
      window.removeEventListener('mousemove', this.calibrationListener)
    }

    // Set up one-time calibration on next mouse move
    this.calibrationListener = this.handlePointerMove
    window.addEventListener('mousemove', this.calibrationListener, { once: true, passive: true })
  }

  private watchChanges() {
    const rearm = () => {
      this.needsRecal = true
      this.armCalibration()
    }

    // Re-calibrate on any viewport/window changes
    window.addEventListener('resize', rearm)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) rearm()
    })
    window.addEventListener('focus', rearm)
    document.addEventListener('fullscreenchange', rearm)

    if (window.visualViewport) {
      visualViewport.addEventListener('resize', rearm)
      visualViewport.addEventListener('scroll', rearm)
    }
  }

  private startPositionPoll(intervalMs: number = 100) {
    // Poll for window position changes
    this.posTimer = window.setInterval(() => {
      const sx = window.screenX ?? window.screenLeft ?? 0
      const sy = window.screenY ?? window.screenTop ?? 0
      const dSx = sx - this.lastScreenXY.x
      const dSy = sy - this.lastScreenXY.y

      // If window moved and we're calibrated, adjust translation
      if ((dSx || dSy) && this.dx != null && !this.needsRecal) {
        this.dx -= dSx
        this.dy -= dSy
      }

      this.lastScreenXY = { x: sx, y: sy }

      // Check for monitor/DPR changes
      if (window.devicePixelRatio !== this.lastDPR ||
          screen.width !== this.lastScreenWH.w ||
          screen.height !== this.lastScreenWH.h) {
        this.lastDPR = window.devicePixelRatio
        this.lastScreenWH = { w: screen.width, h: screen.height }
        this.needsRecal = true
        this.armCalibration()
      }
    }, intervalMs)
  }

  private async tryMultiScreen() {
    // Try to use multi-screen API if available
    if ('getScreenDetails' in window) {
      try {
        const details = await (window as any).getScreenDetails()
        const rearm = () => {
          this.needsRecal = true
          this.armCalibration()
        }
        details.addEventListener('currentscreenchange', rearm)
        details.addEventListener('screenschange', rearm)
      } catch {
        // Ignore if blocked by permissions
      }
    }
  }

  /**
   * Map normalized screen coordinates (0-1) to viewport coordinates
   */
  map(normalizedX: number, normalizedY: number, options: { clamp?: boolean } = {}): MappedCoordinates {
    const { clamp = true } = options

    // Handle fullscreen mode
    if (document.fullscreenElement) {
      const vv = window.visualViewport || {
        offsetLeft: 0,
        offsetTop: 0,
        width: window.innerWidth,
        height: window.innerHeight
      }

      let clientX = vv.offsetLeft + normalizedX * vv.width
      let clientY = vv.offsetTop + normalizedY * vv.height

      if (clamp) {
        clientX = Math.max(0, Math.min(window.innerWidth, clientX))
        clientY = Math.max(0, Math.min(window.innerHeight, clientY))
      }

      const inViewport = clientX >= 0 && clientX <= window.innerWidth &&
                        clientY >= 0 && clientY <= window.innerHeight

      return {
        clientX,
        clientY,
        pageX: clientX + window.scrollX,
        pageY: clientY + window.scrollY,
        viewport01: { x: clientX / window.innerWidth, y: clientY / window.innerHeight },
        calibrated: !this.needsRecal && this.dx != null,
        inViewport
      }
    }

    // Not calibrated yet - use proportional mapping as fallback
    if (this.dx == null || this.needsRecal) {
      let clientX = window.innerWidth * normalizedX
      let clientY = window.innerHeight * normalizedY

      if (clamp) {
        clientX = Math.max(0, Math.min(window.innerWidth, clientX))
        clientY = Math.max(0, Math.min(window.innerHeight, clientY))
      }

      const inViewport = clientX >= 0 && clientX <= window.innerWidth &&
                        clientY >= 0 && clientY <= window.innerHeight

      return {
        clientX,
        clientY,
        pageX: clientX + window.scrollX,
        pageY: clientY + window.scrollY,
        viewport01: { x: clientX / window.innerWidth, y: clientY / window.innerHeight },
        calibrated: false,
        inViewport
      }
    }

    // Calibrated: use screen coordinates + translation offset
    const screenWidth = screen.width
    const screenHeight = screen.height
    let clientX = normalizedX * screenWidth + this.dx
    let clientY = normalizedY * screenHeight + this.dy

    if (clamp) {
      clientX = Math.max(0, Math.min(window.innerWidth, clientX))
      clientY = Math.max(0, Math.min(window.innerHeight, clientY))
    }

    const inViewport = clientX >= 0 && clientX <= window.innerWidth &&
                      clientY >= 0 && clientY <= window.innerHeight

    return {
      clientX,
      clientY,
      pageX: clientX + window.scrollX,
      pageY: clientY + window.scrollY,
      viewport01: { x: clientX / window.innerWidth, y: clientY / window.innerHeight },
      calibrated: true,
      inViewport
    }
  }

  /**
   * Force recalibration on next mouse movement
   */
  recalibrate() {
    this.needsRecal = true
    this.armCalibration()
  }

  /**
   * Get current calibration status
   */
  getCalibrationStatus(): { calibrated: boolean; dx: number | null; dy: number | null } {
    return {
      calibrated: !this.needsRecal && this.dx != null,
      dx: this.dx,
      dy: this.dy
    }
  }

  /**
   * Clean up resources
   */
  destroy() {
    if (this.posTimer) {
      clearInterval(this.posTimer)
      this.posTimer = null
    }

    if (this.calibrationListener) {
      window.removeEventListener('mousemove', this.calibrationListener)
      this.calibrationListener = null
    }
  }
}

// Singleton instance
export const screenToViewportMapper = new ScreenToViewportMapper()