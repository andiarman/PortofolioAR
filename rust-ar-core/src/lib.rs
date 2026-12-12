#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

/// Static 4-float output buffer for UV repeat/offset results:
/// [repeat_x, repeat_y, offset_x, offset_y]
static mut UV_OUT: [f32; 4] = [1.0, 1.0, 0.0, 0.0];

#[no_mangle]
pub extern "C" fn get_uv_out_ptr() -> *const f32 {
    core::ptr::addr_of!(UV_OUT) as *const f32
}

/// Compute aspect-ratio-preserving cover UV crop so the AR video plane
/// never stretches regardless of video vs target photo dimensions.
#[no_mangle]
pub extern "C" fn compute_uv_crop(video_w: f32, video_h: f32, plane_aspect: f32) {
    if video_w <= 0.0 || video_h <= 0.0 || plane_aspect <= 0.0 {
        return;
    }
    let video_aspect = video_w / video_h;
    let diff = if video_aspect > plane_aspect {
        video_aspect - plane_aspect
    } else {
        plane_aspect - video_aspect
    };

    let (rx, ry, ox, oy) = if diff < 0.01 {
        (1.0_f32, 1.0_f32, 0.0_f32, 0.0_f32)
    } else if video_aspect > plane_aspect {
        let scale_x = plane_aspect / video_aspect;
        (scale_x, 1.0, (1.0 - scale_x) * 0.5, 0.0)
    } else {
        let scale_y = video_aspect / plane_aspect;
        (1.0, scale_y, 0.0, (1.0 - scale_y) * 0.5)
    };

    unsafe {
        UV_OUT[0] = rx;
        UV_OUT[1] = ry;
        UV_OUT[2] = ox;
        UV_OUT[3] = oy;
    }
}

/// Frame-rate-independent exponential smoothing for AR plane opacity,
/// preventing harsh flicker during brief mobile hand-shake.
#[no_mangle]
pub extern "C" fn smooth_opacity(current: f32, visible: i32, dt: f32) -> f32 {
    let target = if visible != 0 { 1.0_f32 } else { 0.0_f32 };
    let speed = if visible != 0 { 14.0_f32 } else { 10.0_f32 };
    let clamped_dt = if dt < 0.0 {
        0.0
    } else if dt > 0.1 {
        0.1
    } else {
        dt
    };
    // Fast 1 - exp(-x) approximation for no_std
    let x = speed * clamped_dt;
    let alpha = x / (1.0 + x);
    current + (target - current) * alpha
}
