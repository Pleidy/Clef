#import <AppKit/AppKit.h>
#import <mach/mach.h>
#define NAPI_VERSION 8
#include <node_api.h>

// Match Activity Monitor's used-memory categories. File-backed pages are reclaimable.
static napi_value memory(napi_env env, napi_callback_info info) {
  vm_statistics64_data_t vm = {0};
  mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
  mach_port_t host = mach_host_self();
  kern_return_t status = host_statistics64(host, HOST_VM_INFO64, (host_info64_t)&vm, &count);
  mach_port_deallocate(mach_task_self(), host);
  napi_value result;
  if (status != KERN_SUCCESS || count < HOST_VM_INFO64_COUNT) {
    napi_get_null(env, &result);
    return result;
  }
  uint64_t pages = (uint64_t)vm.wire_count + vm.compressor_page_count
                 + vm.internal_page_count - MIN(vm.internal_page_count, vm.purgeable_count);
  double used = (double)pages * vm_page_size / NSProcessInfo.processInfo.physicalMemory;
  napi_create_int32(env, MIN(100, lround(used * 100)), &result);
  return result;
}

// Reserve the same slot as values change. Only enabled columns take space.
static void text(NSString *s, CGFloat x, CGFloat width, BOOL caption, NSColor *color) {
  NSDictionary *attrs = @{
    NSFontAttributeName: [NSFont monospacedDigitSystemFontOfSize:caption ? 7.5 : 9.5 weight:NSFontWeightSemibold],
    NSForegroundColorAttributeName: [color colorWithAlphaComponent:caption ? 0.74 : 1]
  };
  NSMutableAttributedString *line = [[NSMutableAttributedString alloc] initWithString:s attributes:attrs];
  // Keep the rate unit on the number's baseline and its slash inside the 18 pt icon.
  if (!caption && [s hasSuffix:@"B/s"]) {
    NSRange space = [s rangeOfString:@" "];
    if (space.location != NSNotFound) {
      [line addAttribute:NSFontAttributeName value:[NSFont systemFontOfSize:7.5 weight:NSFontWeightSemibold]
                   range:NSMakeRange(space.location, s.length - space.location)];
    }
  }
  NSSize box = line.size;
  CGFloat y=caption?13.5:4.5;
  // Fit exceptionally wide rates without shifting the labels of adjacent columns.
  CGFloat y0=round(2*y-box.height)/2;
  if (box.width<=width) {
    [line drawAtPoint:NSMakePoint(x+round(width-box.width)/2,y0)];
    return;
  }
  [NSGraphicsContext saveGraphicsState];
  NSAffineTransform *position=[NSAffineTransform transform];
  [position translateXBy:x yBy:y0];
  [position scaleXBy:width/box.width yBy:1];
  [position concat];
  [line drawAtPoint:NSZeroPoint];
  [NSGraphicsContext restoreGraphicsState];
}

static CGFloat column(NSString *label, NSString *value, CGFloat width, CGFloat x, BOOL draw, NSColor *color) {
  if (!value.length) return x;
  x+=3;
  if (draw) {
    text(label,x,width,YES,color);
    text(value,x,width,NO,color);
  }
  return x+width;
}

static CGFloat layout(NSString * __strong *values, BOOL draw) {
  BOOL cpu=[values[11] isEqualToString:@"1"], mem=[values[12] isEqualToString:@"1"];
  NSColor *ink=(cpu || mem) && [values[10] isEqualToString:@"1"] ? NSColor.whiteColor : NSColor.blackColor;
  CGFloat x=14;
  if (draw) {
    NSBezierPath *mark = [NSBezierPath bezierPath];
    mark.lineWidth = 1.6;
    mark.lineCapStyle = NSLineCapStyleRound;
    for (int k=0; k<2; k++) {
      CGFloat y=k ? 4.5 : 13.5;
      [mark moveToPoint:NSMakePoint(1, y)];
      [mark lineToPoint:NSMakePoint(10, 18-y)];
      [mark lineToPoint:NSMakePoint(13, 18-y)];
    }
    [mark moveToPoint:NSMakePoint(8,9)];
    [mark lineToPoint:NSMakePoint(12,9)];
    [ink setStroke];
    [mark stroke];
    if (values[9].length) {
      [ink setFill];
      [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(0,0,4,4)] fill];
    }
  }
  x=column(@"tok/s",values[0],20,x,draw,ink);
  x=column(@"CPU",values[1],22,x,draw,cpu ? NSColor.systemRedColor : ink);
  x=column(values[6],values[2],22,x,draw,mem ? NSColor.systemRedColor : ink);
  x=column(values[3],values[4],24,x,draw,ink);
  x=column(@"▶",values[5],16,x,draw,ink);
  x=column(@"↓",values[7],40,x,draw,ink);
  x=column(@"↑",values[8],40,x,draw,ink);
  return x+1;
}

// Draw only when displayed values change. The template's alpha works on both light and dark menu bars.
static napi_value draw(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t n=13;
    napi_value args[13], result;
    napi_get_cb_info(env,info,&n,args,NULL,NULL);
    if (n!=13 || !NSThread.isMainThread) return NULL;
    NSString *values[13];
    for (size_t i=0;i<n;i++) {
      char value[64]={0};
      if (napi_get_value_string_utf8(env,args[i],value,sizeof(value),NULL)!=napi_ok) return NULL;
      values[i]=[NSString stringWithUTF8String:value] ?: @"";
    }
    NSBitmapImageRep *image=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
      pixelsWide:layout(values,NO)*2 pixelsHigh:36 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
      isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext=[NSGraphicsContext graphicsContextWithBitmapImageRep:image];
    NSAffineTransform *scale=[NSAffineTransform transform];
    [scale scaleBy:2];
    [scale concat];
    layout(values,YES);
    [NSGraphicsContext restoreGraphicsState];
    NSData *png=[image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    napi_create_buffer_copy(env,png.length,png.bytes,NULL,&result);
    return result;
  }
}

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[]={
    {"memory",NULL,memory,NULL,NULL,NULL,napi_default,NULL},
    {"draw",NULL,draw,NULL,NULL,NULL,napi_default,NULL}
  };
  napi_define_properties(env,exports,2,methods);
  return exports;
}
