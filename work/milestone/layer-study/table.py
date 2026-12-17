from show import *
want={
'CALayer':'(set(Bounds|Position|Frame|Transform|AffineTransform|Opacity|AnchorPoint|Contents|ContentsScale|CornerRadius|Sublayers|Mask|SublayerTransform|ContentsRect|MasksToBounds|ZPosition|Hidden):|addSublayer:|insertSublayer:atIndex:|removeFromSuperlayer|addAnimation:forKey:|removeAllAnimations|removeAnimationForKey:|_copyRenderLayer:layerFlags:commitFlags:|_set.*urface.*|_.*urface.*|position|transform|bounds|contents|opacity|anchorPoint|frame|dealloc)',
'CAAnimation':'(set(BeginTime|Duration|TimingFunction|Speed|TimeOffset|RepeatCount|Autoreverses):|duration|beginTime|_copyRender.*|timingFunction)',
'CABasicAnimation':'(set(FromValue|ToValue|ByValue):|fromValue|toValue|_copyRender.*)',
'CAPropertyAnimation':'(set(KeyPath|Additive|Cumulative):|keyPath|animationWithKeyPath:)',
'CAPresentationModifier':'.*',
'CATransaction':'(commit|setAnimationDuration:|flush|begin)',
'CASpringAnimation':'set.*:',
'CAMediaTimingFunction':'(functionWith.*|initWithControl.*)',
'CAContext':'(setLayer:|layer|contextId|setContextId:)',
'CAIOSurfaceLayer':'.*'}
for a,n in sorted(named.items()):
 cl,met=n.split('::',1)
 if cl in want and re.fullmatch(want[cl],met):print(hex(a),digest(a),finish(a)-a,n)
