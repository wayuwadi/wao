#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>

// Single producer, serialized by the region handle. The working file exists
// only during capture. Release removes it on success, cancellation and error.
@interface WaoMovie : NSObject
@property(nonatomic,strong) NSURL *file;
@property(nonatomic,strong) AVAssetWriter *writer;
@property(nonatomic,strong) AVAssetWriterInput *track;
@property(nonatomic,strong) AVAssetWriterInputPixelBufferAdaptor *pool;
@property(nonatomic) double start, elapsed;
@property(nonatomic) NSInteger count;
@end

@implementation WaoMovie
- (instancetype)initWithWidth:(size_t)width height:(size_t)height {
  if (!(self=[super init])) return nil;
  NSString *name = [NSString stringWithFormat:@"wao-%@.mp4",NSUUID.UUID.UUIDString];
  _file = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name]];
  _writer = [[AVAssetWriter alloc] initWithURL:_file fileType:AVFileTypeMPEG4 error:nil];
  if (!_writer) return nil;
  _track = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{
    AVVideoCodecKey:AVVideoCodecTypeH264, AVVideoWidthKey:@(width), AVVideoHeightKey:@(height),
    AVVideoCompressionPropertiesKey:@{AVVideoAverageBitRateKey:@2000000,AVVideoAllowFrameReorderingKey:@NO}}];
  _track.expectsMediaDataInRealTime=YES;
  _pool = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:_track
    sourcePixelBufferAttributes:@{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA),
      (id)kCVPixelBufferWidthKey:@(width),(id)kCVPixelBufferHeightKey:@(height),
      (id)kCVPixelBufferCGBitmapContextCompatibilityKey:@YES}];
  if (![_writer canAddInput:_track]) return nil;
  [_writer addInput:_track];
  if (![_writer startWriting]) return nil;
  [_writer startSessionAtSourceTime:kCMTimeZero];
  return self;
}

- (int)append:(CGImageRef)image at:(double)now {
  if (!image || _writer.status != AVAssetWriterStatusWriting) return -3;
  if (!_count) _start = now;
  NSNumber *length = nil;
  [_file getResourceValue:&length forKey:NSURLFileSizeKey error:nil];
  if (length.unsignedLongLongValue >= 37*1024*1024 || now-_start >= 120) return 2;
  for (int attempt=0; !_track.readyForMoreMediaData && attempt<100; attempt++)
    [NSThread sleepForTimeInterval:0.005];
  if (!_track.readyForMoreMediaData || !_pool.pixelBufferPool) return _count ? 2 : -3;
  CVPixelBufferRef pixel = NULL;
  if (CVPixelBufferPoolCreatePixelBuffer(NULL,_pool.pixelBufferPool,&pixel)!=kCVReturnSuccess) return -3;
  if (CVPixelBufferLockBaseAddress(pixel,0)!=kCVReturnSuccess) { CVPixelBufferRelease(pixel); return -3; }
  CGColorSpaceRef space=CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  size_t w=CVPixelBufferGetWidth(pixel),h=CVPixelBufferGetHeight(pixel);
  CGContextRef ctx=CGBitmapContextCreate(CVPixelBufferGetBaseAddress(pixel),w,h,8,
      CVPixelBufferGetBytesPerRow(pixel),space,kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaNoneSkipFirst);
  CGColorSpaceRelease(space);
  if (ctx) { CGContextDrawImage(ctx,CGRectMake(0,0,w,h),image); CGContextRelease(ctx); }
  CVPixelBufferUnlockBaseAddress(pixel,0);
  _elapsed=now-_start;
  BOOL ok=ctx && [_pool appendPixelBuffer:pixel withPresentationTime:CMTimeMakeWithSeconds(_elapsed,60000)];
  CVPixelBufferRelease(pixel);
  if (ok) _count++;
  return ok ? 1 : -3;
}

- (NSData *)finish {
  if (!_count || _writer.status != AVAssetWriterStatusWriting) return nil;
  [_track markAsFinished];
  [_writer endSessionAtSourceTime:CMTimeMakeWithSeconds(_elapsed+0.1,60000)];
  dispatch_semaphore_t done=dispatch_semaphore_create(0);
  [_writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(done);}];
  if (dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,15*NSEC_PER_SEC)) ||
      _writer.status != AVAssetWriterStatusCompleted) return nil;
  NSData *result=[NSData dataWithContentsOfURL:_file];
  return result.length && result.length<=40*1024*1024 ? result : nil;
}

- (void)dealloc {
  if (_writer.status==AVAssetWriterStatusWriting) [_writer cancelWriting];
  if (_file) [NSFileManager.defaultManager removeItemAtURL:_file error:nil];
}
@end
