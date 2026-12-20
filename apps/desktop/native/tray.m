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

static CGFloat text(NSString *s, CGFloat x, CGFloat y, CGFloat size, BOOL muted) {
  NSDictionary *attrs = @{
    NSFontAttributeName: [NSFont monospacedDigitSystemFontOfSize:size weight:NSFontWeightSemibold],
    NSForegroundColorAttributeName: [NSColor colorWithWhite:0 alpha:muted ? 0.74 : 1]
  };
  NSSize box = [s sizeWithAttributes:attrs];
  if (x >= 0) [s drawAtPoint:NSMakePoint(x, round(2*y - box.height)/2) withAttributes:attrs];
  return ceil(box.width);
}

// Center both rows on the same pixel grid as the CPU and memory rows.
static CGFloat stacked(NSString *value, NSString *label, BOOL valueOnTop, CGFloat x, BOOL draw) {
  CGFloat size=valueOnTop?9.5:8.5;
  CGFloat number=text(value,-1,0,size,NO), caption=text(label,-1,0,8,YES);
  CGFloat width=MAX(number,caption);
  if (draw) {
    text(value,x+(width-number)/2,label.length?(valueOnTop?13.5:4.5):9,size,NO);
    if (label.length) text(label,x+(width-caption)/2,valueOnTop?4.5:13.5,8,YES);
  }
  return width;
}

static const CGFloat markWidth=14;
static CGFloat columnStart(CGFloat edge) {
  return edge + (edge==markWidth ? 2 : 5);
}

static CGFloat layout(NSString * __strong *values, BOOL draw) {
  NSString *speed=values[0], *cpu=values[1], *ram=values[2], *window=values[3], *pct=values[4];
  CGFloat x=markWidth;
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
    [NSColor.blackColor setStroke];
    [mark stroke];
  }
  if (speed.length) {
    x+=4;
    x+=stacked(speed,@"tok/s",YES,x,draw);
  }
  if (cpu.length || ram.length) {
    x=columnStart(x);
    BOOL both=cpu.length && ram.length;
    CGFloat labelWidth=MAX(text(@"CPU",-1,0,8,YES),text(values[6],-1,0,8,YES));
    CGFloat width=MAX(text(cpu,-1,0,8.5,NO),text(ram,-1,0,8.5,NO));
    for (int k=0;k<2;k++) {
      NSString *value=values[k+1];
      if (!value.length) continue;
      CGFloat y=both?(k?4.5:13.5):9;
      text(k?values[6]:@"CPU",draw?x:-1,y,8,YES);
      text(value,draw?x+labelWidth+2+width-text(value,-1,0,8.5,NO):-1,y,8.5,NO);
    }
    x+=labelWidth+width+2;
  }
  if (pct.length) {
    x=columnStart(x);
    x+=stacked(pct,window,NO,x,draw);
  }
  if (values[5].length) {
    x=columnStart(x);
    x+=text(values[5],draw?x:-1,9,8.5,NO);
  }
  if (values[7].length) {
    x=columnStart(x);
    CGFloat width=MAX(text(values[7],-1,0,8.5,NO),text(values[8],-1,0,8.5,NO));
    for (int i=0;i<2;i++) {
      CGFloat y=i?4.5:13.5;
      NSString *value=values[7+i];
      text(i?@"↑":@"↓",draw?x:-1,y,9,YES);
      text(value,draw?x+9+width-text(value,-1,0,8.5,NO):-1,y,8.5,NO);
    }
    x+=width+9;
  }
  return ceil(x)+1;
}

// Draw only when displayed values change. The template's alpha works on both light and dark menu bars.
static napi_value draw(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t n=9;
    napi_value args[9], result;
    napi_get_cb_info(env,info,&n,args,NULL,NULL);
    if (n!=9 || !NSThread.isMainThread) return NULL;
    NSString *values[9];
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
