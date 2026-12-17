// SPDX-License-Identifier: AGPL-3.0-only
// A self-contained device build with no network or file access.
#import <UIKit/UIKit.h>

@interface Hello : UIViewController
@end

@implementation Hello {
    NSInteger count;
    UILabel *titleLabel;
}
- (void)press {
    count++;
    titleLabel.text = count == 1 ? @"Hello back!" :
        [NSString stringWithFormat:@"%ld taps", (long)count];
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor colorWithRed:20/255.0 green:65/255.0 blue:104/255.0 alpha:1];
    UIColor *aqua = [UIColor colorWithRed:.59 green:.94 blue:.85 alpha:1];
    UILabel *kicker = [UILabel new];
    kicker.text = @"TABPHONE";
    kicker.textColor = aqua;
    kicker.font = [UIFont monospacedSystemFontOfSize:15 weight:UIFontWeightBold];
    titleLabel = [UILabel new];
    titleLabel.text = @"Hello, iOS!";
    titleLabel.font = [UIFont systemFontOfSize:46 weight:UIFontWeightBold];
    titleLabel.textColor = UIColor.whiteColor;
    UILabel *info = [UILabel new];
    info.text = @"Your app is running in this tab.";
    info.font = [UIFont systemFontOfSize:18];
    info.textColor = UIColor.whiteColor;
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    [button setTitle:@"Say hello" forState:UIControlStateNormal];
    [button setTitleColor:self.view.backgroundColor forState:UIControlStateNormal];
    button.titleLabel.font = [UIFont systemFontOfSize:18 weight:UIFontWeightSemibold];
    button.backgroundColor = aqua;
    button.layer.cornerRadius = 27;
    [button addTarget:self action:@selector(press) forControlEvents:UIControlEventTouchUpInside];
    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[kicker, titleLabel, info, button]];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.alignment = UIStackViewAlignmentCenter;
    stack.spacing = 12;
    [stack setCustomSpacing:42 afterView:info];
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.centerXAnchor constraintEqualToAnchor:self.view.centerXAnchor],
        [stack.centerYAnchor constraintEqualToAnchor:self.view.centerYAnchor],
        [button.widthAnchor constraintEqualToConstant:192],
        [button.heightAnchor constraintEqualToConstant:54]
    ]];
}
@end

@interface Scene : UIResponder <UIWindowSceneDelegate>
@property(nonatomic,strong) UIWindow *window;
@end
@implementation Scene
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    self.window.rootViewController = [Hello new];
    [self.window makeKeyAndVisible];
}
@end

@interface App : UIResponder <UIApplicationDelegate>
@end
@implementation App
@end

int main(int argc, char **argv) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass(App.class)); }
}
