//! Library-grid thumbnails of cover images.
//!
//! Covers are untrusted: decoding is bounded by `image::Limits` (dimensions and
//! total allocation) so a small file that claims huge dimensions fails instead
//! of exhausting memory, which matters most in the browser's WASM heap.

use std::io::Cursor;

use image::{DynamicImage, ImageDecoder, ImageError, ImageReader, Limits, RgbImage};
use thiserror::Error;

/// Fits a 2x-density library card; covers are scaled down to fit inside this box.
pub const THUMBNAIL_MAX_WIDTH: u32 = 400;
pub const THUMBNAIL_MAX_HEIGHT: u32 = 600;

const MAX_SOURCE_DIMENSION: u32 = 10_000;
const MAX_DECODE_ALLOC: u64 = 128 * 1024 * 1024;
const JPEG_QUALITY: u8 = 82;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ThumbnailError {
    #[error("unrecognised image format")]
    UnknownFormat,
    #[error("image is too large to thumbnail")]
    TooLarge,
    #[error("cannot decode image: {0}")]
    Decode(String),
    #[error("cannot encode thumbnail: {0}")]
    Encode(String),
}

/// A JPEG of `image` (JPEG, PNG, GIF or WebP) fitted within
/// [`THUMBNAIL_MAX_WIDTH`] x [`THUMBNAIL_MAX_HEIGHT`].
pub fn thumbnail(image: &[u8]) -> Result<Vec<u8>, ThumbnailError> {
    thumbnail_within(image, THUMBNAIL_MAX_WIDTH, THUMBNAIL_MAX_HEIGHT)
}

/// As [`thumbnail`], fitted within `max_width` x `max_height`. Never upscales;
/// keeps the aspect ratio; applies EXIF orientation; flattens transparency
/// onto white.
pub fn thumbnail_within(
    image: &[u8],
    max_width: u32,
    max_height: u32,
) -> Result<Vec<u8>, ThumbnailError> {
    let mut img = decode(image)?;
    if img.width() > max_width || img.height() > max_height {
        // Area averaging: as sharp as CatmullRom for downscaling a cover, and
        // about four times faster, which dominates a large library's first scan.
        img = img.thumbnail(max_width, max_height);
    }
    let rgb = flatten_onto_white(&img);

    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode_image(&rgb)
        .map_err(|e| ThumbnailError::Encode(e.to_string()))?;
    Ok(out)
}

fn decode(bytes: &[u8]) -> Result<DynamicImage, ThumbnailError> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| ThumbnailError::Decode(e.to_string()))?;
    if reader.format().is_none() {
        return Err(ThumbnailError::UnknownFormat);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_DIMENSION);
    limits.max_image_height = Some(MAX_SOURCE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);
    reader.limits(limits);

    let mut decoder = reader.into_decoder().map_err(decode_error)?;
    let orientation = decoder.orientation().map_err(decode_error)?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(decode_error)?;
    img.apply_orientation(orientation);
    Ok(img)
}

fn decode_error(e: ImageError) -> ThumbnailError {
    match e {
        ImageError::Limits(_) => ThumbnailError::TooLarge,
        ImageError::Unsupported(_) => ThumbnailError::UnknownFormat,
        other => ThumbnailError::Decode(other.to_string()),
    }
}

/// JPEG has no alpha. Dropping it would turn transparent pixels into whatever
/// colour they hide (often black), so composite onto white instead.
fn flatten_onto_white(img: &DynamicImage) -> RgbImage {
    if !img.color().has_alpha() {
        return img.to_rgb8();
    }
    let rgba = img.to_rgba8();
    RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let a = u16::from(a);
        let blend = |c: u8| ((u16::from(c) * a + 255 * (255 - a) + 127) / 255) as u8;
        image::Rgb([blend(r), blend(g), blend(b)])
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};

    fn encode(img: &RgbaImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(img.clone())
            .write_to(&mut out, format)
            .unwrap();
        out.into_inner()
    }

    fn solid(width: u32, height: u32, colour: [u8; 4]) -> RgbaImage {
        RgbaImage::from_pixel(width, height, Rgba(colour))
    }

    fn decoded(jpeg: &[u8]) -> DynamicImage {
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8], "output is a JPEG");
        image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg).unwrap()
    }

    #[test]
    fn scales_a_large_cover_down_keeping_aspect_ratio() {
        let png = encode(&solid(1600, 2400, [10, 60, 200, 255]), ImageFormat::Png);
        let thumb = decoded(&thumbnail(&png).unwrap());
        assert_eq!((thumb.width(), thumb.height()), (400, 600));
    }

    #[test]
    fn fits_a_wide_image_by_width() {
        let png = encode(&solid(2000, 500, [0, 0, 0, 255]), ImageFormat::Png);
        let thumb = decoded(&thumbnail(&png).unwrap());
        assert_eq!((thumb.width(), thumb.height()), (400, 100));
    }

    #[test]
    fn never_upscales() {
        let png = encode(&solid(60, 90, [0, 0, 255, 255]), ImageFormat::Png);
        let thumb = decoded(&thumbnail(&png).unwrap());
        assert_eq!((thumb.width(), thumb.height()), (60, 90));
    }

    #[test]
    fn accepts_jpeg_gif_and_webp() {
        let img = solid(800, 1200, [200, 30, 30, 255]);
        let rgb = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
        let mut jpeg = Cursor::new(Vec::new());
        rgb.write_to(&mut jpeg, ImageFormat::Jpeg).unwrap();
        for bytes in [
            jpeg.into_inner(),
            encode(&img, ImageFormat::Gif),
            encode(&img, ImageFormat::WebP),
        ] {
            let thumb = decoded(&thumbnail(&bytes).unwrap());
            assert_eq!((thumb.width(), thumb.height()), (400, 600));
        }
    }

    #[test]
    fn flattens_transparency_onto_white() {
        let png = encode(&solid(40, 40, [0, 0, 0, 0]), ImageFormat::Png);
        let thumb = decoded(&thumbnail(&png).unwrap()).to_rgb8();
        let [r, g, b] = thumb.get_pixel(20, 20).0;
        assert!(r > 250 && g > 250 && b > 250, "got {r},{g},{b}");
    }

    #[test]
    fn rejects_non_images() {
        assert_eq!(
            thumbnail(b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            Err(ThumbnailError::UnknownFormat)
        );
        assert_eq!(thumbnail(b""), Err(ThumbnailError::UnknownFormat));
    }

    #[test]
    fn rejects_truncated_images() {
        let png = encode(&solid(100, 100, [1, 2, 3, 255]), ImageFormat::Png);
        assert!(matches!(
            thumbnail(&png[..png.len() / 2]),
            Err(ThumbnailError::Decode(_))
        ));
    }

    #[test]
    fn refuses_dimension_bombs_without_decoding() {
        // A valid 1x1 PNG whose header claims 50000 x 50000 (10 GB of RGBA).
        let mut png = encode(&solid(1, 1, [0, 0, 0, 255]), ImageFormat::Png);
        // Signature (8) + IHDR length (4) + "IHDR" (4): width and height follow.
        png[16..20].copy_from_slice(&50_000u32.to_be_bytes());
        png[20..24].copy_from_slice(&50_000u32.to_be_bytes());
        let crc = crc32(&png[12..29]);
        png[29..33].copy_from_slice(&crc.to_be_bytes());
        assert_eq!(thumbnail(&png), Err(ThumbnailError::TooLarge));
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = !0u32;
        for &byte in bytes {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                crc = if crc & 1 == 1 {
                    (crc >> 1) ^ 0xEDB8_8320
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }
}
