#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

/// Static 4-float output buffer:
/// [0..4] used for UV crop [repeat_x, repeat_y, offset_x, offset_y]
/// or Light Estimation [intensity, r_tint, g_tint, b_tint]
static mut OUT_BUF: [f32; 4] = [1.0, 1.0, 0.0, 0.0];

/// Scratch buffer for camera frame RGBA sampling (16x16 = 256 pixels * 4 bytes = 1024 bytes)
static mut FRAME_SAMPLE: [u8; 1024] = [128; 1024];

#[no_mangle]
pub extern "C" fn get_out_ptr() -> *const f32 {
    core::ptr::addr_of!(OUT_BUF) as *const f32
}

#[no_mangle]
pub extern "C" fn get_sample_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(FRAME_SAMPLE) as *mut u8
}

/// Compute aspect-ratio-preserving cover UV crop so the AR plane never stretches.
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
        OUT_BUF[0] = rx;
        OUT_BUF[1] = ry;
        OUT_BUF[2] = ox;
        OUT_BUF[3] = oy;
    }
}

/// Frame-rate-independent exponential smoothing for opacity.
#[no_mangle]
pub extern "C" fn smooth_opacity(current: f32, visible: i32, dt: f32) -> f32 {
    let target = if visible != 0 { 1.0_f32 } else { 0.0_f32 };
    let speed = if visible != 0 { 14.0_f32 } else { 10.0_f32 };
    let clamped_dt = clamp_dt(dt);
    let x = speed * clamped_dt;
    let alpha = x / (1.0 + x);
    current + (target - current) * alpha
}

/// Smooth spring-like scale-in / scale-out transition for 3D AR models.
#[no_mangle]
pub extern "C" fn smooth_scale(current: f32, visible: i32, dt: f32) -> f32 {
    let target = if visible != 0 { 1.0_f32 } else { 0.01_f32 };
    let speed = if visible != 0 { 11.0_f32 } else { 15.0_f32 };
    let clamped_dt = clamp_dt(dt);
    let x = speed * clamped_dt;
    let alpha = x / (1.0 + x);
    current + (target - current) * alpha
}

/// Real-time Camera Light Estimation:
/// Reads `pixel_count` RGBA pixels from FRAME_SAMPLE and outputs:
/// [intensity (0.55..1.65), r_tint, g_tint, b_tint]
#[no_mangle]
pub extern "C" fn estimate_lighting(pixel_count: usize) {
    let count = if pixel_count > 256 { 256 } else { pixel_count };
    if count == 0 {
        return;
    }

    let mut sum_r: u32 = 0;
    let mut sum_g: u32 = 0;
    let mut sum_b: u32 = 0;

    unsafe {
        let mut i = 0;
        while i < count {
            let base = i * 4;
            sum_r += FRAME_SAMPLE[base] as u32;
            sum_g += FRAME_SAMPLE[base + 1] as u32;
            sum_b += FRAME_SAMPLE[base + 2] as u32;
            i += 1;
        }
    }

    let n = count as f32;
    let avg_r = (sum_r as f32) / (n * 255.0);
    let avg_g = (sum_g as f32) / (n * 255.0);
    let avg_b = (sum_b as f32) / (n * 255.0);

    // Perceived luminance (Rec. 709)
    let luma = 0.2126 * avg_r + 0.7152 * avg_g + 0.0722 * avg_b;
    let intensity = 0.6 + luma * 1.1;

    // Subtle white-balance / ambient color tint (blended 35% toward neutral white)
    let max_c = if avg_r > avg_g {
        if avg_r > avg_b { avg_r } else { avg_b }
    } else if avg_g > avg_b {
        avg_g
    } else {
        avg_b
    };
    let norm = if max_c > 0.05 { max_c } else { 1.0 };
    let r_tint = 0.65 + 0.35 * (avg_r / norm);
    let g_tint = 0.65 + 0.35 * (avg_g / norm);
    let b_tint = 0.65 + 0.35 * (avg_b / norm);

    unsafe {
        OUT_BUF[0] = intensity;
        OUT_BUF[1] = r_tint;
        OUT_BUF[2] = g_tint;
        OUT_BUF[3] = b_tint;
    }
}

#[inline]
fn clamp_dt(dt: f32) -> f32 {
    if dt < 0.0 {
        0.0
    } else if dt > 0.1 {
        0.1
    } else {
        dt
    }
}
