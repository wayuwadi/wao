#import <AppKit/AppKit.h>
#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <dispatch/dispatch.h>
#import <stdlib.h>
#import <string.h>

static void wao_chat_clipboard_run_on_main_sync(dispatch_block_t block) {
  if ([NSThread isMainThread]) {
    block();
  } else {
    dispatch_sync(dispatch_get_main_queue(), block);
  }
}

static char *wao_chat_clipboard_strdup(NSString *str) {
  if (!str) return NULL;
  const char *utf8 = [str UTF8String];
  return utf8 ? strdup(utf8) : NULL;
}

static void wao_chat_clipboard_set_error(char **out_error, NSString *message) {
  if (!out_error) return;
  if (*out_error) {
    free(*out_error);
    *out_error = NULL;
  }
  *out_error = wao_chat_clipboard_strdup(message ?: @"复制失败，请重试");
}

void wao_chat_clipboard_free_str(char *ptr) {
  if (ptr) free(ptr);
}

static BOOL wao_data_is_png(NSData *data) {
  static const uint8_t sig[8] = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
  return data.length >= sizeof(sig) && memcmp(data.bytes, sig, sizeof(sig)) == 0;
}

static BOOL wao_data_is_gif(NSData *data) {
  return data.length >= 6 &&
         (memcmp(data.bytes, "GIF87a", 6) == 0 || memcmp(data.bytes, "GIF89a", 6) == 0);
}

static NSData *wao_encode_cgimage_as_png(CGImageRef image) {
  if (!image) return nil;
  NSMutableData *data = [NSMutableData data];
  CGImageDestinationRef dest = CGImageDestinationCreateWithData(
      (__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
  if (!dest) return nil;
  CGImageDestinationAddImage(dest, image, NULL);
  BOOL ok = CGImageDestinationFinalize(dest);
  CFRelease(dest);
  return ok && data.length > 0 ? data : nil;
}

@interface WaoDecodedChatImage : NSObject
@property(nonatomic, strong) NSURL *fileURL;
@property(nonatomic, copy) NSString *fileName;
@property(nonatomic, copy) NSString *mime;
@property(nonatomic, strong) NSData *rawData;
@property(nonatomic, strong) NSData *pngData;
@property(nonatomic, strong) NSData *tiffData;
@property(nonatomic, strong) NSData *gifData;
@end

@implementation WaoDecodedChatImage
@end

static WaoDecodedChatImage *wao_decode_chat_image(NSDictionary *entry, char **out_error) {
  NSString *filePath = [entry[@"filePath"] isKindOfClass:[NSString class]] ? entry[@"filePath"] : nil;
  NSString *fileName = [entry[@"fileName"] isKindOfClass:[NSString class]] ? entry[@"fileName"] : @"image.png";
  NSString *mime = [entry[@"mime"] isKindOfClass:[NSString class]] ? entry[@"mime"] : @"image/png";
  if (filePath.length == 0) {
    wao_chat_clipboard_set_error(out_error, @"图片路径无效，请重试");
    return nil;
  }
  NSData *rawData = [NSData dataWithContentsOfFile:filePath];
  if (!rawData || rawData.length == 0) {
    wao_chat_clipboard_set_error(out_error, @"无法读取暂存图片，请重试");
    return nil;
  }

  NSData *pngData = wao_data_is_png(rawData) ? rawData : nil;
  NSData *gifData = wao_data_is_gif(rawData) ? rawData : nil;

  CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)rawData, NULL);
  if (!src) {
    wao_chat_clipboard_set_error(out_error, @"图片解码失败，无法写入剪贴板");
    return nil;
  }
  CGImageRef cgImage = CGImageSourceCreateImageAtIndex(src, 0, NULL);
  CFRelease(src);
  if (!cgImage) {
    wao_chat_clipboard_set_error(out_error, @"图片解码失败，无法写入剪贴板");
    return nil;
  }

  if (!pngData) {
    pngData = wao_encode_cgimage_as_png(cgImage);
  }
  NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImage];
  NSData *tiffData = rep ? [rep TIFFRepresentation] : nil;
  CGImageRelease(cgImage);

  if (!pngData || pngData.length == 0) {
    wao_chat_clipboard_set_error(out_error, @"图片转换为 PNG 失败，请重试");
    return nil;
  }

  WaoDecodedChatImage *decoded = [WaoDecodedChatImage new];
  decoded.fileURL = [NSURL fileURLWithPath:filePath];
  decoded.fileName = fileName.length > 0 ? fileName : @"image.png";
  decoded.mime = mime.length > 0 ? mime : @"image/png";
  decoded.rawData = rawData;
  decoded.pngData = pngData;
  decoded.tiffData = tiffData;
  decoded.gifData = gifData;
  return decoded;
}

static NSString *wao_rtfd_safe_filename(WaoDecodedChatImage *img) {
  if ([img.mime.lowercaseString isEqualToString:@"image/webp"]) {
    NSString *stem = [img.fileName stringByDeletingPathExtension];
    if (stem.length == 0) stem = @"image";
    return [stem stringByAppendingPathExtension:@"png"];
  }
  return img.fileName.length > 0 ? img.fileName : @"image.png";
}

static NSData *wao_build_rtfd_data(NSArray *segments,
                                   NSArray<WaoDecodedChatImage *> *images,
                                   NSString *fallbackText) {
  NSMutableAttributedString *attr = [[NSMutableAttributedString alloc] init];
  NSFont *font = [NSFont systemFontOfSize:14.0];
  NSDictionary *textAttrs = font ? @{NSFontAttributeName: font} : @{};

  void (^appendNewlineIfNeeded)(void) = ^{
    if (attr.length == 0) return;
    NSString *current = attr.string;
    if (current.length > 0 && [current characterAtIndex:current.length - 1] != '\n') {
      [attr appendAttributedString:[[NSAttributedString alloc] initWithString:@"\n" attributes:textAttrs]];
    }
  };

  if ([segments isKindOfClass:[NSArray class]] && segments.count > 0) {
    for (id rawSeg in segments) {
      if (![rawSeg isKindOfClass:[NSDictionary class]]) continue;
      NSDictionary *seg = (NSDictionary *)rawSeg;
      NSString *kind = [seg[@"kind"] isKindOfClass:[NSString class]] ? seg[@"kind"] : @"";
      if ([kind isEqualToString:@"text"]) {
        NSString *segText = [seg[@"text"] isKindOfClass:[NSString class]] ? seg[@"text"] : @"";
        if (segText.length == 0) continue;
        appendNewlineIfNeeded();
        [attr appendAttributedString:[[NSAttributedString alloc] initWithString:segText attributes:textAttrs]];
      } else if ([kind isEqualToString:@"image"]) {
        NSNumber *idxNum = [seg[@"imageIndex"] isKindOfClass:[NSNumber class]] ? seg[@"imageIndex"] : nil;
        if (!idxNum) continue;
        NSInteger idx = [idxNum integerValue];
        if (idx < 0 || (NSUInteger)idx >= images.count) continue;
        WaoDecodedChatImage *img = images[(NSUInteger)idx];
        appendNewlineIfNeeded();
        NSData *attachData = [img.mime.lowercaseString isEqualToString:@"image/webp"] ? img.pngData : img.rawData;
        NSFileWrapper *wrapper = [[NSFileWrapper alloc] initRegularFileWithContents:attachData];
        wrapper.preferredFilename = wao_rtfd_safe_filename(img);
        NSTextAttachment *att = [[NSTextAttachment alloc] initWithFileWrapper:wrapper];
        [attr appendAttributedString:[NSAttributedString attributedStringWithAttachment:att]];
      }
    }
  } else {
    if (fallbackText.length > 0) {
      [attr appendAttributedString:[[NSAttributedString alloc] initWithString:fallbackText attributes:textAttrs]];
    }
    for (WaoDecodedChatImage *img in images) {
      appendNewlineIfNeeded();
      NSData *attachData = [img.mime.lowercaseString isEqualToString:@"image/webp"] ? img.pngData : img.rawData;
      NSFileWrapper *wrapper = [[NSFileWrapper alloc] initRegularFileWithContents:attachData];
      wrapper.preferredFilename = wao_rtfd_safe_filename(img);
      NSTextAttachment *att = [[NSTextAttachment alloc] initWithFileWrapper:wrapper];
      [attr appendAttributedString:[NSAttributedString attributedStringWithAttachment:att]];
    }
  }

  if (attr.length == 0) return nil;
  return [attr RTFDFromRange:NSMakeRange(0, attr.length)
          documentAttributes:@{NSDocumentTypeDocumentAttribute: NSRTFDTextDocumentType}];
}

static void wao_populate_image_item(NSPasteboardItem *item, WaoDecodedChatImage *img) {
  [item setString:img.fileURL.absoluteString forType:NSPasteboardTypeFileURL];
  [item setData:img.pngData forType:NSPasteboardTypePNG];
  if (img.tiffData.length > 0) {
    [item setData:img.tiffData forType:NSPasteboardTypeTIFF];
  }
  if (img.gifData.length > 0) {
    [item setData:img.gifData forType:@"com.compuserve.gif"];
  }
}

static int wao_write_chat_media_to_pasteboard(NSPasteboard *pb,
                                              const char *payload_json,
                                              char **out_error) {
  if (!pb || !payload_json) {
    wao_chat_clipboard_set_error(out_error, @"剪贴板参数无效");
    return 0;
  }
  NSData *jsonData = [NSData dataWithBytes:payload_json length:strlen(payload_json)];
  NSError *parseErr = nil;
  id parsed = [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:&parseErr];
  if (![parsed isKindOfClass:[NSDictionary class]] || parseErr) {
    wao_chat_clipboard_set_error(out_error, @"剪贴板参数解析失败");
    return 0;
  }
  NSDictionary *payload = (NSDictionary *)parsed;
  NSString *mode = [payload[@"mode"] isKindOfClass:[NSString class]] ? payload[@"mode"] : @"";
  NSString *cleanText = [payload[@"text"] isKindOfClass:[NSString class]] ? payload[@"text"] : @"";
  NSString *htmlStr = [payload[@"html"] isKindOfClass:[NSString class]] ? payload[@"html"] : @"";
  NSArray *segments = [payload[@"segments"] isKindOfClass:[NSArray class]] ? payload[@"segments"] : @[];
  NSArray *rawImages = [payload[@"images"] isKindOfClass:[NSArray class]] ? payload[@"images"] : @[];

  if (rawImages.count == 0) {
    wao_chat_clipboard_set_error(out_error, @"没有可复制的图片");
    return 0;
  }
  BOOL isRich = [mode isEqualToString:@"rich"];
  if (!isRich && ![mode isEqualToString:@"image"]) {
    wao_chat_clipboard_set_error(out_error, @"不支持的复制模式");
    return 0;
  }
  if (isRich && [cleanText stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].length == 0) {
    wao_chat_clipboard_set_error(out_error, @"图文复制缺少正文内容");
    return 0;
  }

  NSMutableArray<WaoDecodedChatImage *> *images = [NSMutableArray arrayWithCapacity:rawImages.count];
  for (id rawEntry in rawImages) {
    if (![rawEntry isKindOfClass:[NSDictionary class]]) {
      wao_chat_clipboard_set_error(out_error, @"图片信息无效");
      return 0;
    }
    WaoDecodedChatImage *decoded = wao_decode_chat_image((NSDictionary *)rawEntry, out_error);
    if (!decoded) return 0;
    [images addObject:decoded];
  }

  NSMutableArray<NSPasteboardItem *> *pbItems = [NSMutableArray arrayWithCapacity:images.count];
  if (!isRich) {
    for (WaoDecodedChatImage *img in images) {
      NSPasteboardItem *item = [NSPasteboardItem new];
      wao_populate_image_item(item, img);
      [pbItems addObject:item];
    }
  } else {
    NSData *rtfdData = wao_build_rtfd_data(segments, images, cleanText);
    WaoDecodedChatImage *first = images[0];
    NSPasteboardItem *primary = [NSPasteboardItem new];
    if (rtfdData.length > 0) {
      [primary setData:rtfdData forType:NSPasteboardTypeRTFD];
    }
    if (htmlStr.length > 0) {
      [primary setString:htmlStr forType:NSPasteboardTypeHTML];
    }
    wao_populate_image_item(primary, first);
    [primary setString:cleanText forType:NSPasteboardTypeString];
    [pbItems addObject:primary];

    for (NSUInteger i = 1; i < images.count; i++) {
      NSPasteboardItem *extra = [NSPasteboardItem new];
      wao_populate_image_item(extra, images[i]);
      [pbItems addObject:extra];
    }
  }

  [pb clearContents];
  BOOL ok = [pb writeObjects:pbItems];
  if (!ok) {
    wao_chat_clipboard_set_error(out_error, @"写入系统剪贴板失败，请重试");
    return 0;
  }
  return 1;
}

int wao_chat_copy_media_general(const char *payload_json, char **out_error) {
  @autoreleasepool {
    __block int ok = 0;
    __block char *errCopy = NULL;
    wao_chat_clipboard_run_on_main_sync(^{
      ok = wao_write_chat_media_to_pasteboard([NSPasteboard generalPasteboard], payload_json, &errCopy);
    });
    if (out_error) {
      *out_error = errCopy;
    } else if (errCopy) {
      free(errCopy);
    }
    return ok;
  }
}

int wao_chat_copy_media_unique_inspect(const char *payload_json,
                                       char **out_inspect_json,
                                       char **out_error) {
  @autoreleasepool {
    if (out_inspect_json) *out_inspect_json = NULL;
    NSPasteboard *pb = [NSPasteboard pasteboardWithUniqueName];
    if (!pb) {
      wao_chat_clipboard_set_error(out_error, @"无法创建私有测试剪贴板");
      return 0;
    }
    int ok = 0;
    @try {
      ok = wao_write_chat_media_to_pasteboard(pb, payload_json, out_error);
      if (!ok) return 0;

      NSArray<NSPasteboardType> *types = [pb types] ?: @[];
      NSArray<NSPasteboardItem *> *items = [pb pasteboardItems] ?: @[];
      NSMutableArray *itemTypes = [NSMutableArray arrayWithCapacity:items.count];
      for (NSPasteboardItem *item in items) {
        [itemTypes addObject:[item types] ?: @[]];
      }

      NSArray<NSURL *> *urlObjs = [pb readObjectsForClasses:@[[NSURL class]]
                                                    options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}] ?: @[];
      NSMutableArray<NSString *> *fileUrls = [NSMutableArray arrayWithCapacity:urlObjs.count];
      for (NSURL *url in urlObjs) {
        if (url.isFileURL && url.path) {
          [fileUrls addObject:url.path];
        }
      }

      id filenamesObj = [pb propertyListForType:@"NSFilenamesPboardType"];
      NSArray *filenames = [filenamesObj isKindOfClass:[NSArray class]] ? filenamesObj : @[];

      NSData *pngData = [pb dataForType:NSPasteboardTypePNG];
      NSData *tiffData = [pb dataForType:NSPasteboardTypeTIFF];
      NSData *gifData = [pb dataForType:@"com.compuserve.gif"];
      NSString *html = [pb stringForType:NSPasteboardTypeHTML];
      NSString *plainText = [pb stringForType:NSPasteboardTypeString];
      NSData *rtfdData = [pb dataForType:NSPasteboardTypeRTFD];

      NSMutableArray<NSNumber *> *rtfdAttachmentSizes = [NSMutableArray array];
      NSMutableArray<NSString *> *rtfdAttachmentNames = [NSMutableArray array];
      NSString *rtfdText = @"";
      if (rtfdData.length > 0) {
        NSAttributedString *decodedAttr = [[NSAttributedString alloc] initWithRTFD:rtfdData documentAttributes:nil];
        if (decodedAttr) {
          NSMutableString *stripped = [decodedAttr.string mutableCopy];
          [stripped replaceOccurrencesOfString:@"\uFFFC"
                                    withString:@""
                                       options:0
                                         range:NSMakeRange(0, stripped.length)];
          rtfdText = stripped;
          [decodedAttr enumerateAttribute:NSAttachmentAttributeName
                                  inRange:NSMakeRange(0, decodedAttr.length)
                                  options:0
                               usingBlock:^(id value, NSRange range, BOOL *stop) {
                                 (void)range;
                                 (void)stop;
                                 if (![value isKindOfClass:[NSTextAttachment class]]) return;
                                 NSTextAttachment *att = (NSTextAttachment *)value;
                                 NSFileWrapper *fw = att.fileWrapper;
                                 NSData *content = fw.regularFileContents;
                                 [rtfdAttachmentSizes addObject:@(content.length)];
                                 [rtfdAttachmentNames addObject:(fw.preferredFilename ?: @"")];
                               }];
        }
      }

      NSDictionary *report = @{
        @"types": types,
        @"itemCount": @(items.count),
        @"itemTypes": itemTypes,
        @"fileUrls": fileUrls,
        @"filenames": filenames,
        @"pngLen": @(pngData.length),
        @"pngValid": @(wao_data_is_png(pngData)),
        @"tiffLen": @(tiffData.length),
        @"gifLen": @(gifData.length),
        @"html": html ?: [NSNull null],
        @"plainText": plainText ?: [NSNull null],
        @"rtfdLen": @(rtfdData.length),
        @"rtfdText": rtfdText,
        @"rtfdAttachmentCount": @(rtfdAttachmentSizes.count),
        @"rtfdAttachmentSizes": rtfdAttachmentSizes,
        @"rtfdAttachmentNames": rtfdAttachmentNames,
      };
      NSData *reportData = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
      if (!reportData) {
        wao_chat_clipboard_set_error(out_error, @"序列化私有剪贴板检测结果失败");
        return 0;
      }
      NSString *reportStr = [[NSString alloc] initWithData:reportData encoding:NSUTF8StringEncoding];
      if (out_inspect_json) {
        *out_inspect_json = wao_chat_clipboard_strdup(reportStr);
      }
    } @finally {
      [pb releaseGlobally];
    }
    return ok;
  }
}
